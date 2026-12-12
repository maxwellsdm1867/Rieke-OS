"""Disposable, sealed SQLite projection of verified metadata (never acquisition truth).

The caller supplies a generation derived from all verified source/metadata inputs.
Readers pin that generation; no method modifies the published database.
"""
from __future__ import annotations
import copy
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import weakref
import zlib
from collections import OrderedDict
from collections.abc import Mapping
from contextlib import contextmanager
from urllib.parse import unquote

import disco.navigation.tree as tree
import disco.navigation.predicates as predicates
from disco.metadata.cache_lifecycle import CacheNamespace
from disco.metadata.metadata_objects import Encoder as MetadataEncoder, Decoder as MetadataDecoder

FORMAT = 3  # Shared ancestors are referenced by source revision and exact UUID.
CHUNK_SIZE = 256
CACHE_SIZE = 64
DETAIL_CACHE_BYTES = 8 * 1024 * 1024
# Per-key value reads borrow one bounded, adaptively sized window of the scope
# per connection. A window starts at one key and doubles while callers walk the
# scope in order; random access stays at one key per read. Never the whole scope.
VALUE_WINDOW_MAX = 512


def _json(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def _sha(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def _signature(path):
    stat = os.stat(path)
    return stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns


class _FrozenMapping(Mapping):
    """Read-only mapping shared by every caller of one opened generation."""
    __slots__ = ('_data',)
    def __init__(self, data): self._data = data
    def __getitem__(self, key): return self._data[key]
    def __iter__(self): return iter(self._data)
    def __len__(self): return len(self._data)
    def __repr__(self): return f'_FrozenMapping({self._data!r})'


def _freeze(value):
    if isinstance(value, dict):
        return _FrozenMapping({key: _freeze(item) for key, item in value.items()})
    if isinstance(value, (list, tuple)):
        return tuple(_freeze(item) for item in value)
    return value


def _raw_definition(field):
    key = field['id']
    if key in tree.NOTE_FIELDS:
        return dict(id=key, label=tree.NOTE_FIELDS[key], category='Recorded notes', path=key)
    if key in tree.BASE_FIELDS:
        label, category, path = tree.BASE_FIELDS[key]
        return dict(id=key, label=label, category=category, path=path)
    if key.startswith(('joint/', 'stimulus/', 'h5/')):
        return {name: field[name] for name in ('id','label','category','path','components') if name in field}
    parts = [unquote(part).replace('~1','/').replace('~0','~') for part in key.split('/')]
    names = {'experiment':'Experiment','cell':'Cell','group':'Epoch group','block':'Epoch block','epoch':'Epoch'}
    prefix = names[parts[1]]+' · ' if parts[0]=='metadata' else 'Epoch · ' if parts[0]=='properties' else ''
    return dict(id=key,label=prefix+tree.humanize(parts[-1]),category=field['category'],path='.'.join(parts))


def _install_h5_inventory(connection, sources, definitions, field_numbers):
    """Register source dictionaries once, then join inherited values by integer ID."""
    inventories = [source for source in sources if source.get('h5_attribute_inventory')]
    if not inventories:
        return {}
    from workspace_h5_attributes import field_definitions, field_value_rows, epoch_value_ids
    connection.execute('CREATE TEMP TABLE raw_value(local_id INTEGER PRIMARY KEY, field_no INTEGER, value_id INTEGER)')
    connection.execute('CREATE TEMP TABLE raw_link(epoch_uuid TEXT, local_id INTEGER)')
    connection.execute('CREATE TEMP TABLE raw_fields(field_no INTEGER PRIMARY KEY,field_id TEXT UNIQUE)')
    receipts = {}
    for source in inventories:
        sha = source['source_sha256']
        descriptor = source['h5_attribute_inventory']
        if descriptor['source_sha256'] != sha:
            raise ValueError('H5 attribute inventory belongs to another source')
        expected = {}
        for field in field_definitions(descriptor):
            key = field['id']
            if not key.startswith('h5/') or key in expected:
                raise ValueError('Invalid or duplicate recorded H5 field')
            if key not in field_numbers:
                number = len(field_numbers) + 1
                field_numbers[key] = number
                definitions[key] = _raw_definition(field)
                connection.execute('INSERT INTO fields VALUES(?,?,?)', (number,key,_json(definitions[key])))
            expected[key] = field_numbers[key]
        connection.executemany('INSERT INTO raw_fields(field_no,field_id) VALUES(?,?)',((n,k) for k,n in expected.items()))
        registered, = connection.execute('SELECT count(*) FROM raw_fields JOIN fields USING(field_no,field_id)').fetchone()
        if registered != len(expected) or registered != descriptor['field_count']:
            raise ValueError('H5 field inventory count differs from its descriptor')
        for local_id, key, raw in field_value_rows(descriptor):
            number = expected[key]
            connection.execute('INSERT OR IGNORE INTO field_values(field_no,value_json) VALUES(?,?)', (number,raw))
            value_id, = connection.execute('SELECT value_id FROM field_values WHERE field_no=? AND value_json=?', (number,raw)).fetchone()
            connection.execute('INSERT INTO raw_value VALUES(?,?,?)', (local_id,number,value_id))
        connection.executemany('INSERT INTO raw_link VALUES(?,?)', epoch_value_ids(descriptor))
        expected_links, = connection.execute('SELECT count(*) FROM raw_link').fetchone()
        inserted = connection.execute("""INSERT INTO epoch_values(epoch_id,field_no,value_id)
            SELECT e.epoch_id,v.field_no,v.value_id FROM raw_link l JOIN raw_value v USING(local_id)
            JOIN epochs e ON e.epoch_uuid=l.epoch_uuid AND e.source_sha=?""", (sha,)).rowcount
        if inserted != expected_links:
            raise ValueError('H5 attribute association references another source or an unknown value')
        linked, = connection.execute('SELECT count(DISTINCT field_no) FROM raw_link JOIN raw_value USING(local_id)').fetchone()
        receipts[sha] = {'source_sha256': sha, 'inventory_sha256': descriptor['sha256'],
            'contract': descriptor['contract'], 'logical_sha256': descriptor['logical_sha256'],
            'registered_field_count': registered, 'unassociated_field_count': registered-linked,
            'epoch_field_associations': inserted}
        connection.execute('DELETE FROM raw_link')
        connection.execute('DELETE FROM raw_value')
        connection.execute('DELETE FROM raw_fields')
    connection.execute('DROP TABLE raw_link')
    connection.execute('DROP TABLE raw_value')
    connection.execute('DROP TABLE raw_fields')
    return receipts


class DiskMetadataIndex:
    @classmethod
    def build(cls, path, rows, details, sources, generation, project_uuid):
        path=Path(path)
        namespace=CacheNamespace(path.parent,'metadata',project_uuid)
        with namespace.writer(path.name):
            # Another process may have finished this immutable generation while
            # we waited. Reuse its verified inode so existing lazy readers stay
            # usable; a reader lease prevents reclamation after this open.
            try:
                return cls.open(path,generation,project_uuid)
            except (OSError,ValueError,sqlite3.DatabaseError):
                pass
            return cls._build(path,rows,details,sources,generation,project_uuid)

    @classmethod
    def _build(cls, path, rows, details, sources, generation, project_uuid):
        path = Path(path)
        sources = tuple(sources)
        path.parent.mkdir(parents=True, exist_ok=True)
        builder_lease=CacheNamespace(path.parent,'metadata',project_uuid).lease(path.name)
        fd, temporary = tempfile.mkstemp(prefix=path.name+'.', suffix='.building', dir=path.parent)
        os.close(fd)
        connection = sqlite3.connect(temporary)
        definitions, field_numbers = {}, {}
        try:
            connection.executescript('''
                PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
                CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
                CREATE TABLE epochs(epoch_id INTEGER PRIMARY KEY,epoch_uuid TEXT UNIQUE NOT NULL,
                    source_sha TEXT,cell_uuid TEXT,row_json TEXT NOT NULL,detail_blob BLOB NOT NULL,fingerprint TEXT NOT NULL);
                CREATE INDEX epochs_source ON epochs(source_sha);
                CREATE INDEX epochs_cell ON epochs(cell_uuid,epoch_uuid);
                CREATE TABLE fields(field_no INTEGER PRIMARY KEY,field_id TEXT UNIQUE NOT NULL,definition_json TEXT NOT NULL);
                CREATE TABLE field_values(value_id INTEGER PRIMARY KEY,field_no INTEGER NOT NULL,value_json TEXT NOT NULL,
                    UNIQUE(field_no,value_json));
                CREATE TABLE epoch_values(epoch_id INTEGER,field_no INTEGER,value_id INTEGER,
                    PRIMARY KEY(epoch_id,field_no)) WITHOUT ROWID;
                CREATE INDEX values_reverse ON epoch_values(field_no,value_id,epoch_id);
                CREATE TABLE sources(source_sha TEXT PRIMARY KEY,source_json TEXT NOT NULL);
            ''')
            metadata_encoder = MetadataEncoder(connection)
            connection.executemany('INSERT INTO sources VALUES(?,?)',[(s['source_sha256'],_json(s)) for s in sources])
            row_list = list(rows.values()) if isinstance(rows, Mapping) else list(rows)
            value_cache = OrderedDict()
            for offset in range(0,len(row_list),CHUNK_SIZE):
                chunk = row_list[offset:offset+CHUNK_SIZE]
                chunk_details = {row['epoch_uuid']:details[row['epoch_uuid']] for row in chunk}
                summary, values = tree.catalog(chunk,chunk_details,sources=sources,include_h5=False)
                for field in summary['fields']:
                    key = field['id']
                    if key.startswith('joint/') or key in definitions:
                        continue
                    definition = _raw_definition(field)
                    number = len(field_numbers)+1
                    definitions[key],field_numbers[key] = definition,number
                    connection.execute('INSERT INTO fields VALUES(?,?,?)',(number,key,_json(definition)))
                for row in chunk:
                    identity = row['epoch_uuid']; datum=chunk_details[identity]
                    fingerprint = hashlib.sha256(json.dumps({'epoch':datum,'source_sha256':row.get('source_sha256')},sort_keys=True,allow_nan=False).encode()).hexdigest()
                    cursor=connection.execute('INSERT INTO epochs(epoch_uuid,source_sha,cell_uuid,row_json,detail_blob,fingerprint) VALUES(?,?,?,?,?,?)',
                        (identity,row.get('source_sha256'),row.get('cell_uuid'),_json(row),metadata_encoder.encode(row, datum),fingerprint))
                    epoch_id=cursor.lastrowid
                    links=[]
                    for key,value in values[identity].items():
                        if key.startswith('joint/'): continue
                        number=field_numbers[key]; encoded=tree.value_key(value); cache_key=(number,encoded)
                        value_id=value_cache.get(cache_key)
                        if value_id is None:
                            connection.execute('INSERT OR IGNORE INTO field_values(field_no,value_json) VALUES(?,?)',cache_key)
                            value_id=connection.execute('SELECT value_id FROM field_values WHERE field_no=? AND value_json=?',cache_key).fetchone()[0]
                            value_cache[cache_key]=value_id
                            if len(value_cache)>8192: value_cache.popitem(last=False)
                        links.append((epoch_id,number,value_id))
                    connection.executemany('INSERT INTO epoch_values VALUES(?,?,?)',links)
            h5_coverage = _install_h5_inventory(connection, sources, definitions, field_numbers)
            if h5_coverage:
                connection.execute('INSERT INTO meta VALUES(?,?)', ('h5_attribute_coverage',_json(h5_coverage)))
            # Empty indexes still expose the stable base schema.
            for key,(label,category,field_path) in tree.BASE_FIELDS.items():
                if key not in definitions:
                    definition=dict(id=key,label=label,category=category,path=field_path)
                    connection.execute('INSERT INTO fields(field_id,definition_json) VALUES(?,?)',(key,_json(definition)))
            connection.executemany('INSERT INTO meta VALUES(?,?)',[(key,_json(value)) for key,value in
                dict(format=FORMAT,generation=generation,project_uuid=project_uuid,complete=True).items()])
            connection.commit()
            if connection.execute('PRAGMA quick_check').fetchone()[0]!='ok': raise ValueError('Metadata index integrity check failed')
            connection.close()
            provisional=cls();provisional.path=Path(temporary).resolve();provisional.generation=generation;provisional.project_uuid=project_uuid
            provisional._signature=_signature(temporary);provisional._definitions=list(definitions.values())
            if not provisional._definitions:
                provisional._definitions=[dict(id=key,label=label,category=category,path=field_path) for key,(label,category,field_path) in tree.BASE_FIELDS.items()]
            provisional._catalog_cache=None;provisional._predicate_cache=None
            catalog=provisional.catalog();predicate_catalog=provisional.predicate_catalog()
            summary_connection=sqlite3.connect(temporary)
            try:
                with summary_connection:
                    summary_connection.executemany('INSERT INTO meta VALUES(?,?)',[('catalog',_json(catalog)),('predicate_catalog',_json(predicate_catalog))])
            finally:
                summary_connection.close()
            seal=dict(format=FORMAT,generation=generation,project_uuid=project_uuid,sha256=_sha(temporary))
            seal_path=temporary+'.json'
            with open(seal_path,'w') as stream:
                stream.write(_json(seal));stream.flush();os.fsync(stream.fileno())
            os.replace(temporary,path)
            os.replace(seal_path,str(path)+'.sha256.json')
            return cls.open(path,generation,project_uuid)
        finally:
            connection.close()
            for leftover in (temporary,temporary+'.json'):
                if os.path.exists(leftover): os.unlink(leftover)
            builder_lease.close()

    @classmethod
    def open(cls,path,generation,project_uuid):
        location=Path(path)
        if location.is_symlink():raise ValueError('Derived metadata indexes cannot be symbolic links')
        namespace=CacheNamespace(location.parent,'metadata',project_uuid)
        instance=cls();instance.path=location.resolve();instance.generation=generation;instance.project_uuid=project_uuid
        instance._lease=namespace.lease(location.name)
        instance._closed=False
        try:
            before=_signature(instance.path)
            seal=json.loads(Path(str(instance.path)+'.sha256.json').read_text())
            if any(seal.get(k)!=v for k,v in dict(format=FORMAT,generation=generation,project_uuid=project_uuid).items()):
                raise ValueError('Metadata index generation/project/format mismatch')
            if _sha(instance.path)!=seal.get('sha256') or before!=_signature(instance.path):
                raise ValueError('Metadata index checksum mismatch or changed during verification')
            instance._signature=before;instance._catalog_cache=None;instance._predicate_cache=None
            with instance._connect() as connection:
                metadata={key:json.loads(value) for key,value in connection.execute('SELECT key,value FROM meta')}
                if any(metadata.get(k)!=v for k,v in dict(format=FORMAT,generation=generation,project_uuid=project_uuid,complete=True).items()):
                    raise ValueError('Incomplete or incompatible metadata index')
                if connection.execute('PRAGMA quick_check').fetchone()[0]!='ok': raise ValueError('Metadata index integrity check failed')
                instance._definitions=[json.loads(row[0]) for row in connection.execute('SELECT definition_json FROM fields ORDER BY field_no')]
                instance._catalog_cache=metadata.get('catalog');instance._predicate_cache=metadata.get('predicate_catalog')
                instance._epoch_count=connection.execute('SELECT COUNT(*) FROM epochs').fetchone()[0]
                # Admission work belongs to verified opening, never the first
                # interactive UUID probe. Keep SQLite's existing lower semantics.
                instance._lowercase_identities=not connection.execute(
                    'SELECT EXISTS(SELECT 1 FROM epochs WHERE epoch_uuid<>lower(epoch_uuid))').fetchone()[0]
            instance._detail_cache=OrderedDict();instance._detail_lock=threading.RLock();instance._details_reference=None
            instance._detail_cache_costs={};instance._detail_cache_bytes=0
            instance._metadata_decoder=MetadataDecoder()
            return instance
        except BaseException:
            instance.close();raise

    @property
    def details(self):
        # An exported lazy detail view pins this index. The index only holds a
        # weak reference back to the wrapper, avoiding a reader-lifetime cycle.
        self._check()
        with self._detail_lock:
            result=self._details_reference() if self._details_reference is not None else None
            if result is None:
                result=_Details(self);self._details_reference=weakref.ref(result)
            return result

    def publish(self):
        """Mark current only after the owning service publishes a valid refresh."""
        self._check()
        return CacheNamespace(self.path.parent,'metadata',self.project_uuid).publish([self.path.name])

    def close(self):
        self._closed=True
        lease=getattr(self,'_lease',None)
        if lease is not None:lease.close();self._lease=None
        cache=getattr(self,'_detail_cache',None)
        if cache is not None:cache.clear()
        self._detail_cache_costs={};self._detail_cache_bytes=0
        decoder=getattr(self,'_metadata_decoder',None)
        if decoder is not None:decoder.clear()

    def _check(self):
        if getattr(self,'_closed',False):raise ValueError('Metadata index reader is closed')
        if _signature(self.path)!=self._signature: raise ValueError('Metadata index changed; reopen a verified generation')

    @contextmanager
    def _connect(self,ids=None,start=None,limit=None):
        self._check()
        connection=sqlite3.connect(self.path.as_uri()+'?mode=ro&immutable=1',uri=True)
        try:
            if start is not None:
                # A bounded run of the generation's order beginning at one identity.
                connection.execute('CREATE TEMP TABLE scope(ordinal INTEGER PRIMARY KEY,epoch_id INTEGER UNIQUE)')
                connection.execute('INSERT INTO scope(epoch_id) SELECT epoch_id FROM epochs WHERE epoch_id>=(SELECT epoch_id FROM epochs WHERE epoch_uuid=?) ORDER BY epoch_id LIMIT ?',(start,limit))
            elif ids is None:
                # Full generations already have an ordered identity index. A
                # view preserves scope semantics without copying every identity
                # into a new temporary table for each immutable read.
                connection.execute('CREATE TEMP VIEW scope AS SELECT epoch_id AS ordinal,epoch_id FROM main.epochs')
            else:
                connection.execute('CREATE TEMP TABLE scope(ordinal INTEGER PRIMARY KEY,epoch_id INTEGER UNIQUE)')
                connection.executemany('INSERT OR IGNORE INTO scope SELECT ?,epoch_id FROM epochs WHERE epoch_uuid=?',enumerate(ids))
            yield connection
            self._check()
        finally: connection.close()

    def search_h5_values(self, text, active_sources, limit):
        """Find exact-value predicates from the full recorded dictionary, with bounded replies."""
        sources = tuple(active_sources)
        if not sources or not any(f['id'].startswith('h5/') for f in self._definitions):
            return [], False
        hits = []
        needle = text.casefold()
        with self._connect([]) as conn:
            conn.execute('CREATE TEMP TABLE active_sources(sha TEXT PRIMARY KEY)')
            conn.executemany('INSERT INTO active_sources VALUES(?)', ((sha,) for sha in sources))
            def matches_text(raw):
                if needle in raw.casefold():
                    return True
                return '\\' in raw and needle in _json(json.loads(raw)).casefold()
            conn.create_function('contains_text',1,matches_text,deterministic=True)
            matches = conn.execute("""SELECT f.field_id,v.value_json,count(*)
                FROM fields f CROSS JOIN field_values v ON f.field_no=v.field_no
                CROSS JOIN epoch_values ev ON ev.field_no=v.field_no AND ev.value_id=v.value_id
                JOIN epochs e ON ev.epoch_id=e.epoch_id JOIN active_sources a ON e.source_sha=a.sha
                WHERE f.field_id GLOB 'h5/*' AND contains_text(v.value_json)
                GROUP BY f.field_no,v.value_id ORDER BY f.field_no,v.value_id LIMIT ?""", (limit+1,))
            for key, raw, count in matches:
                if len(hits)==limit:
                    return hits, True
                # Dictionary counts describe the exact recorded JSON spelling.
                # A scientific numeric predicate (1 == 1.0) can match multiple
                # dictionary entries, so activate each hit by its exact value.
                pred = {'field':key,'operator':'eq','value_encoding':'sha256',
                        'value':predicates.h5_value_digest(json.loads(raw))}
                hits.append((key,raw[:160],count,pred))
        return hits, False

    @contextmanager
    def scalar_value_rows(self, field, active_sources, ids=None):
        """Stream a single dictionary, restricted to values witnessed by eligible epochs."""
        with self._connect(ids if active_sources else ()) as db:
            number = db.execute('SELECT field_no FROM fields WHERE field_id=?', (field,)).fetchone()
            if number is None:
                raise ValueError('Choose a recorded field from the predicate catalog')
            if not active_sources:
                yield ()
                return
            db.execute('CREATE TEMP TABLE eligible_sources(sha TEXT PRIMARY KEY)')
            db.executemany('INSERT INTO eligible_sources VALUES(?)', ((sha,) for sha in active_sources))
            scoped = ' JOIN scope s ON s.epoch_id=ev.epoch_id' if ids is not None else ''
            # Both the field dictionary and its reverse epoch associations have
            # covering indexes. A single eligible witness suffices for a choice.
            note_field = field in tree.NOTE_FIELDS
            # Notes store the owner's ordered list. Expose individual strings
            # from that dictionary, retaining the same eligible-epoch witness.
            selected = 'json_quote(note.value)' if note_field else 'v.value_json'
            elements = ', json_each(v.value_json) note' if note_field else ''
            scalar = "note.type='text'" if note_field else "substr(v.value_json,1,1) NOT IN ('[','{','n')"
            rows = db.execute('SELECT DISTINCT ' + selected + ' FROM field_values v' + elements + ''' WHERE v.field_no=?
                AND ''' + scalar + ' AND length(CAST(' + selected + ''' AS BLOB)) <= 4096
                AND EXISTS (SELECT 1 FROM epoch_values ev JOIN epochs e ON e.epoch_id=ev.epoch_id
                  JOIN eligible_sources a ON a.sha=e.source_sha''' + scoped + '''
                  WHERE ev.field_no=v.field_no AND ev.value_id=v.value_id)
                ORDER BY 1''', number)
            yield (json.loads(raw) for raw, in rows)

    def h5_attribute_coverage(self):
        """Read the source-bound coverage proven when this immutable index was built."""
        with self._connect([]) as connection:
            row = connection.execute("SELECT value FROM meta WHERE key='h5_attribute_coverage'").fetchone()
        return json.loads(row[0]) if row else {}

    def values(self,ids=None,fields=None):
        return _Values(self,ids,fields)

    def rows(self):
        with self._connect() as connection:
            return {identity:json.loads(raw) for identity,raw in connection.execute('SELECT epoch_uuid,row_json FROM epochs ORDER BY epoch_id')}

    def trace_record(self, epoch_uuid):
        """One exact row/fingerprint from this sealed publication, with no cohort scan."""
        with self._connect([epoch_uuid]) as connection:
            record = connection.execute('SELECT row_json,fingerprint FROM scope JOIN epochs USING(epoch_id)').fetchone()
            return {'row': json.loads(record[0]), 'fingerprint': record[1]} if record else None

    def cell_epoch_ids(self, cell_uuid):
        """Exact registered cell membership from this checked generation."""
        with self._connect() as connection:
            return [row[0] for row in connection.execute(
                'SELECT epoch_uuid FROM epochs WHERE cell_uuid=? ORDER BY epoch_id', (cell_uuid,))]

    def cell_epoch_count(self, cell_uuid):
        """Count only; no basic-row JSON or metadata details are hydrated."""
        with self._connect() as connection:
            return connection.execute('SELECT COUNT(*) FROM epochs WHERE cell_uuid=?', (cell_uuid,)).fetchone()[0]

    def fingerprints(self,ids=None):
        with self._connect(ids) as connection:
            return dict(connection.execute('SELECT e.epoch_uuid,e.fingerprint FROM scope s JOIN epochs e USING(epoch_id) ORDER BY s.ordinal'))

    def source_projection(self,source_sha,lazy_details=False):
        """Project one source; optionally defer per-epoch metadata decompression.

        Lazy views share the index's bounded detail cache. Cell descriptors read
        only the first epoch of each cell, matching the eager projection's rule.
        """
        with self._connect([]) as connection:
            source=connection.execute('SELECT source_json FROM sources WHERE source_sha=?',(source_sha,)).fetchone()
            if source is None: raise KeyError(source_sha)
            columns='epoch_uuid,row_json,fingerprint' if lazy_details else 'epoch_uuid,row_json,fingerprint,detail_blob'
            records=connection.execute(f'SELECT {columns} FROM epochs WHERE source_sha=? ORDER BY epoch_id',(source_sha,))
            rows,details,fingerprints,cells={},{},{},{}
            for record in records:
                identity,raw,fingerprint=record[:3]
                row=json.loads(raw);rows[identity]=row;fingerprints[identity]=fingerprint
                datum=None
                if not lazy_details:
                    datum=self._metadata_decoder.decode(connection,row,record[3]);details[identity]=datum
                cell_uuid=row.get('cell_uuid')
                if cell_uuid in cells: continue
                if datum is None: datum=self.details[identity]
                cell=datum.get('metadata',{}).get('cell',{})
                raw_date=str(cell.get('start_time') or row.get('date') or '')[:10]
                for fmt in ('%m/%d/%Y','%Y-%m-%d'):
                    try:
                        raw_date=dt.datetime.strptime(raw_date,fmt).date().isoformat();break
                    except ValueError: pass
                cells[cell_uuid]=dict(cell_uuid=cell_uuid,label=row.get('cell_label'),cell_type=row.get('cell_type'),date=raw_date,start_time=cell.get('start_time'))
            if lazy_details: details=_ScopedDetails(self.details,rows)
            return dict(rows=rows,details=details,cells=cells,source=json.loads(source[0]),fingerprints=fingerprints)

    def catalog_definitions(self):
        """Read-only ``field id -> definition`` view of the full catalog.

        Built once per opened generation and shared by every caller: no per-call
        copy. Nested mappings and lists are frozen (read-only mappings, tuples), so
        callers that need a mutable catalog must keep using ``catalog()``.
        """
        self._check()
        view=getattr(self,'_definitions_view',None)
        if view is None:
            catalog=self._catalog_cache if getattr(self,'_catalog_cache',None) is not None else self.catalog()
            view=self._definitions_view=_FrozenMapping({field['id']:_freeze(field) for field in catalog['fields']})
        return view

    def epoch_prefix(self,prefix,limit):
        """Epoch UUIDs starting with a lowercase prefix: an index range probe.

        Returns ``(first limit identities in UUID order, exact total)``, or None
        when this generation holds non-lowercase identities (callers then use
        their own case-insensitive scan).
        """
        if type(prefix) is not str or not prefix or prefix!=prefix.lower() or type(limit) is not int or limit<0:
            raise ValueError('Epoch prefix lookup needs a lowercase prefix and a nonnegative limit')
        upper=prefix[:-1]+chr(ord(prefix[-1])+1)
        with self._connect([]) as connection:
            if getattr(self,'_lowercase_identities',None) is not True:
                return None
            total=connection.execute('SELECT COUNT(*) FROM epochs WHERE epoch_uuid>=? AND epoch_uuid<?',(prefix,upper)).fetchone()[0]
            identities=[row[0] for row in connection.execute(
                'SELECT epoch_uuid FROM epochs WHERE epoch_uuid>=? AND epoch_uuid<? ORDER BY epoch_uuid LIMIT ?',(prefix,upper,limit))]
        return identities,total

    def catalog(self,ids=None,known_fields=None):
        if ids is None and known_fields is None and self._catalog_cache is not None:
            self._check();return copy.deepcopy(self._catalog_cache)
        with self._connect(ids) as connection:
            rows=[json.loads(raw) for raw, in connection.execute('SELECT row_json FROM scope JOIN epochs USING(epoch_id) ORDER BY ordinal')]
            definitions={field['id']:field for field in self._definitions}
            templates = known_fields if known_fields is not None else self.catalog()['fields'] if ids is not None else []
            for field in templates: definitions[field['id']] = field
            # Aggregate the selected epoch/field relation once. Preserve first
            # scope occurrence order, including numeric JSON representations;
            # predicate choice buckets depend on that exact order.
            # Explicit subsets must drive the lookup: SQLite otherwise scans
            # every field/value relation in the generation and probes scope.
            scoped_join=('CROSS JOIN' if ids is not None and
                         len(rows)<getattr(self,'_epoch_count',float('inf')) else 'JOIN')
            statistics={}
            raw_stats={}
            raw_filter=''
            if any(key.startswith('h5/') for key in definitions):
                # Physical acquisition arrays can be much larger than scientific
                # settings. Catalogs carry counts/types; inspection loads values.
                raw_filter="WHERE ev.field_no NOT IN (SELECT field_no FROM fields WHERE field_id GLOB 'h5/*')"
                for number,present,distinct,nonnull,nulls in connection.execute(f'''SELECT ev.field_no,count(*),
                        count(DISTINCT ev.value_id),count(DISTINCT CASE WHEN v.value_json!='null' THEN ev.value_id END),
                        sum(v.value_json='null') FROM scope s {scoped_join} epoch_values ev USING(epoch_id)
                        JOIN field_values v USING(value_id)
                        WHERE ev.field_no IN (SELECT field_no FROM fields WHERE field_id GLOB 'h5/*') GROUP BY ev.field_no'''):
                    raw_stats[number]=(present,distinct,nonnull,nulls)
            for number,raw,count,first in connection.execute(f'''SELECT ev.field_no,v.value_json,COUNT(*),MIN(s.ordinal)
                    FROM scope s {scoped_join} epoch_values ev USING(epoch_id) JOIN field_values v USING(value_id)
                    {raw_filter} GROUP BY ev.field_no,ev.value_id ORDER BY ev.field_no,MIN(s.ordinal)'''):
                statistics.setdefault(number,[]).append((raw,count,first))
            field_numbers=dict(connection.execute('SELECT field_id,field_no FROM fields'))
            for field in self._definitions:
                if field_numbers.get(field['id']) in statistics: definitions[field['id']] = field
            result,_=tree.catalog([],{},known_fields=list(definitions.values()))
            total=len(rows);family=tree.protocol_family(rows);joint_projections={}
            # Null is recorded but excluded from within-cell variation, exactly
            # as the in-memory catalog. Calculate all ordinary columns together.
            varying_numbers={number for number, in connection.execute(f'''SELECT DISTINCT field_no FROM (
                    SELECT ev.field_no FROM scope s {scoped_join} epoch_values ev USING(epoch_id)
                    JOIN epochs e USING(epoch_id) JOIN field_values v USING(value_id)
                    WHERE v.value_json!='null' GROUP BY ev.field_no,e.cell_uuid
                    HAVING COUNT(DISTINCT ev.value_id)>1)''')}
            for field in result['fields']:
                key=field['id']
                if key.startswith('joint/'):
                    projected=dict(self.values(ids=[row['epoch_uuid'] for row in rows],fields=[key]).items())
                    joint_projections[key]=projected
                    field.update(tree._joint_summary(field,projected));continue
                if key.startswith('h5/'):
                    present,distinct,nonnull,nulls=raw_stats.get(field_numbers.get(key),(0,0,0,0))
                    field.update(distinct_count=distinct,missing_count=total-present,recorded_distinct_count=nonnull,
                        varying=nonnull>1,null_count=nulls,count=total,examples=[])
                    continue
                stats=statistics.get(field_numbers.get(key),[])
                distinct=[json.loads(raw) for raw,_,_ in stats];samples=sorted(distinct,key=tree.value_order)[:5]
                examples=[('null (recorded)' if value is None else tree.value_label(value))[:160] for value in samples]
                if key in {'cell','block','group'}:
                    labels={row.get(tree.BASE_FIELDS[key][2]):f"{row.get('date','')} · {row.get('cell_label','Cell')}" if key=='cell' else row.get('block_start_time') if key=='block' else row.get('group_label') for row in rows}
                    examples=[str(labels.get(value) or value)[:160] for value in samples]
                recorded=sum(value is not None for value in distinct)
                field.update(distinct_count=len(stats),missing_count=total-sum(count for _,count,_ in stats),recorded_distinct_count=recorded,varying=recorded>1,null_count=sum(count for raw,count,_ in stats if raw=='null'),count=total,examples=examples)
            tree.annotate_grouping_fields(result['fields'],{},rows,family)
            for field in result['fields']:
                if field['id'].startswith('joint/'):
                    percell={};varies=False
                    for row in rows:
                        val=joint_projections[field['id']][row['epoch_uuid']][field['id']]
                        bucket=percell.setdefault(row.get('cell_uuid'),set());bucket.add(tree.value_key(val))
                        if len(bucket)>1: varies=True;break
                else:
                    varies=field_numbers.get(field['id']) in varying_numbers
                field['varies_within_cell']=varies
            scope_ids=[row['epoch_uuid'] for row in rows]
            suggestions=_suggest(result['fields'],self,scope_ids,family,connection,joint_projections)
            layout=tree.protocol_layout(result['fields'],suggestions,family)
            if layout: result['presets'].insert(0,layout)
            result.update(total=total,protocol_family=family,suggestions=suggestions,suggested_layout=layout)
        if ids is None and known_fields is None: self._catalog_cache=copy.deepcopy(result)
        return result

    def predicate_catalog(self,ids=None):
        ids=None if ids is None else tuple(ids)
        if ids is None and self._predicate_cache is not None:
            self._check();return copy.deepcopy(self._predicate_cache)
        result=self.catalog(ids)
        with self._connect(ids) as connection:
            raw_types={}
            if any(field['id'].startswith('h5/') for field in result['fields']):
                names={'true':'boolean','false':'boolean','integer':'number','real':'number','text':'string'}
                for key,kind in connection.execute('''SELECT DISTINCT f.field_id,json_type(v.value_json)
                    FROM fields f JOIN field_values v USING(field_no) WHERE f.field_id GLOB 'h5/*'
                    AND EXISTS(SELECT 1 FROM epoch_values ev JOIN scope s USING(epoch_id)
                        WHERE ev.field_no=f.field_no AND ev.value_id=v.value_id) '''):
                    raw_types.setdefault(key,set()).add(names.get(kind,kind))
            for field in result['fields']:
                if field['id'].startswith('h5/'):
                    field.update(types=sorted(raw_types.get(field['id'],())),choices=[],choices_truncated=bool(field['distinct_count']))
                    continue
                buckets=[];indexed={};types=set()
                if field['id'].startswith('joint/'):
                    projected=self.values(ids,fields=[field['id']])
                    summary=predicates.predicate_catalog({'fields':[field]},projected)['fields'][0]
                    field.update({key:summary[key] for key in ('types','choices','choices_truncated')});continue
                for raw,count in connection.execute('SELECT v.value_json,COUNT(*) FROM scope s JOIN epoch_values ev USING(epoch_id) JOIN fields f USING(field_no) JOIN field_values v USING(value_id) WHERE f.field_id=? GROUP BY v.value_id ORDER BY MIN(s.ordinal)',(field['id'],)):
                    value=json.loads(raw);kind=predicates.kind(value);types.add(kind)
                    key=predicates.equality_key(value)
                    if key in indexed: indexed[key]['count']+=count
                    elif len(buckets)<=predicates.MAX_CHOICES:
                        bucket=dict(value=value,type=kind,count=count);buckets.append(bucket);indexed[key]=bucket
                field.update(types=sorted(types),choices=buckets[:predicates.MAX_CHOICES],choices_truncated=len(buckets)>predicates.MAX_CHOICES)
        result.update(operators=list(predicates.OPERATORS),predicate_version=2,limits=dict(max_depth=predicates.MAX_DEPTH,max_nodes=predicates.MAX_NODES,max_choices=predicates.MAX_CHOICES))
        if ids is None: self._predicate_cache=copy.deepcopy(result)
        return result

    def match(self,predicate,ids=None):
        # Acquisition UUID equality has a dedicated unique index. Validation
        # needs the known field type, not every recorded UUID decoded twice.
        # Avoid constructing a project-wide temporary scope for a single ID.
        epoch_types=next((field['types'] for field in (self._predicate_cache or {}).get('fields',[])
                          if field['id']=='epoch'),None)
        if (isinstance(predicate,dict) and set(predicate)=={'field','operator','value'}
                and predicate.get('field')=='epoch' and predicate.get('operator')=='eq'
                and epoch_types in ([],['string'])):
            with self._connect([]) as connection:
                representatives={'type':{'epoch':''}} if epoch_types else {}
                validated=predicates.validate(predicate,{'fields':self._definitions},representatives)
                value=validated['value']
                if not isinstance(value,str):
                    return validated,[]
                found=connection.execute('SELECT epoch_uuid FROM epochs WHERE epoch_uuid=?',(value,)).fetchone()
                if found is None:
                    return validated,[]
                if ids is not None and found[0] not in ids:
                    return validated,[]
                return validated,[found[0]]
        with self._connect(ids) as connection:
            referenced=set();pending=[predicate];visited=0
            while pending and visited <= predicates.MAX_NODES:
                node=pending.pop();visited+=1
                if not isinstance(node,dict): continue
                if isinstance(node.get('field'),str): referenced.add(node['field'])
                if isinstance(node.get('not'),dict): pending.append(node['not'])
                for logic in ('all','any'):
                    if isinstance(node.get(logic),list): pending.extend(node[logic][:predicates.MAX_NODES+1])
            connection.execute('CREATE TEMP TABLE validate_fields(field_id TEXT PRIMARY KEY)')
            connection.executemany('INSERT INTO validate_fields VALUES(?)',[(key,) for key in referenced])
            class Representatives:
                def values(inner):
                    for key,raw in connection.execute('SELECT field_id,value_json FROM validate_fields JOIN fields USING(field_id) JOIN field_values USING(field_no)'):
                        yield {key:json.loads(raw)}
            validated=predicates.validate(predicate,{'fields':self._definitions},Representatives())
            universe={row[0] for row in connection.execute('SELECT epoch_id FROM scope')}
            def walk(node):
                if 'all' in node:
                    result=set(universe)
                    for child in node['all']: result.intersection_update(walk(child))
                    return result
                if 'any' in node:
                    result=set()
                    for child in node['any']: result.update(walk(child))
                    return result
                if 'not' in node: return universe-walk(node['not'])
                key=node['field'];matching=[]
                field_number=connection.execute('SELECT field_no FROM fields WHERE field_id=?',(key,)).fetchone()[0]
                for value_id,raw in connection.execute('SELECT value_id,value_json FROM field_values JOIN fields USING(field_no) WHERE field_id=?',(key,)):
                    if predicates.matches(node,{key:json.loads(raw)}): matching.append((value_id,))
                connection.execute('CREATE TEMP TABLE IF NOT EXISTS matching(value_id INTEGER PRIMARY KEY)');connection.execute('DELETE FROM matching')
                connection.executemany('INSERT INTO matching VALUES(?)',matching)
                result={row[0] for row in connection.execute('SELECT ev.epoch_id FROM epoch_values ev JOIN matching USING(value_id) JOIN scope USING(epoch_id) WHERE ev.field_no=?',(field_number,))}
                if predicates.matches(node,{}):
                    present={row[0] for row in connection.execute('SELECT epoch_id FROM scope JOIN epoch_values USING(epoch_id) JOIN fields USING(field_no) WHERE field_id=?',(key,))}
                    result.update(universe-present)
                return result
            matched=walk(validated)
            return validated,[identity for number,identity in connection.execute('SELECT epoch_id,epoch_uuid FROM scope JOIN epochs USING(epoch_id) ORDER BY ordinal') if number in matched]


class _Values(Mapping):
    def __init__(self,index,ids,fields,_start=None,_limit=None):
        self.index=index;self.ids=None if ids is None else tuple(ids);self.fields=None if fields is None else tuple(fields);self.idset=None if self.ids is None else frozenset(self.ids);self.cache=OrderedDict();self._length=None
        self._window={};self._window_hits=0;self._window_size=1;self._next=None;self._positions=None
        self._start=_start;self._limit=_limit
    def __len__(self):
        self.index._check()
        if self._length is None:
            if self.ids is None and hasattr(self.index,'_epoch_count'): self._length=self.index._epoch_count
            else:
                with self.index._connect(self.ids) as connection: self._length=connection.execute('SELECT COUNT(*) FROM scope').fetchone()[0]
        return self._length
    def __iter__(self):
        with self.index._connect(self.ids) as connection:
            for identity, in connection.execute('SELECT epoch_uuid FROM scope JOIN epochs USING(epoch_id) ORDER BY ordinal'): yield identity
    def __getitem__(self,key):
        self.index._check()
        if key not in self.cache:
            if key in self._window: self._window_hits+=1
            else:
                if self.idset is not None and key not in self.idset: raise KeyError(key)
                self._read_window(key)
                if key not in self._window: raise KeyError(key)
            self.cache[key]=self._window[key]
            if len(self.cache)>CACHE_SIZE: self.cache.popitem(last=False)
        self.cache.move_to_end(key);return copy.deepcopy(self.cache[key])
    def _read_window(self,key):
        # One connection reads this key and the scope rows that follow it.
        # Double while the caller continues in scope order; halve otherwise.
        if self._window:
            onward=key==self._next or self._window_hits*2>=len(self._window)>1
            self._window_size=min(VALUE_WINDOW_MAX,self._window_size*2) if onward else max(1,self._window_size//2)
        self._window={};self._window_hits=0;self._next=None;size=self._window_size
        if self.ids is not None:
            if self._positions is None:
                positions={}
                for number,identity in enumerate(self.ids): positions.setdefault(identity,number)
                self._positions=positions
            start=self._positions[key]
            if start+size<len(self.ids): self._next=self.ids[start+size]
            self._window=dict(_Values(self.index,self.ids[start:start+size],self.fields).items())
        else:
            # One extra identity reveals whether the next miss continues in order.
            found=list(_Values(self.index,None,self.fields,_start=key,_limit=size+1).items())
            if len(found)>size: self._next=found[size][0]
            self._window=dict(found[:size])
    def subset(self,ids,fields=None):
        """A streaming view of these identities in their order: one read, not one per key."""
        ids=tuple(ids)
        if self.idset is not None:
            missing=next((key for key in ids if key not in self.idset),None)
            if missing is not None: raise KeyError(missing)
        selected = self.fields if fields is None else fields if self.fields is None else set(self.fields).intersection(fields)
        return _Values(self.index, ids, selected)
    def items(self):
        definitions={field['id']:field for field in self.index._definitions}
        joints={}
        if self.fields is None:
            if all(key in definitions for key in tree.HISTORY_COMPONENTS): joints[tree.HISTORY_JOINT]=tree.HISTORY_COMPONENTS
            requested=None
        else:
            requested=set(self.fields)
            for key in self.fields:
                if key.startswith('joint/'): joints[key]=tree.joint_components(key,definitions)
                elif key not in definitions: raise ValueError('Unknown indexed field: '+key)
        required=None if requested is None else requested|{key for components in joints.values() for key in components}
        with self.index._connect(self.ids,self._start,self._limit) as connection:
            connection.execute('CREATE TEMP TABLE wanted(field_no INTEGER PRIMARY KEY)')
            if required is None: connection.execute('INSERT INTO wanted SELECT field_no FROM fields')
            else: connection.executemany('INSERT INTO wanted SELECT field_no FROM fields WHERE field_id=?',[(key,) for key in required])
            current_id=None;current={}
            query='''SELECT e.epoch_uuid,f.field_id,v.value_json FROM scope s JOIN epochs e USING(epoch_id)
                LEFT JOIN epoch_values ev ON ev.epoch_id=e.epoch_id AND ev.field_no IN (SELECT field_no FROM wanted)
                LEFT JOIN fields f ON f.field_no=ev.field_no LEFT JOIN field_values v ON v.value_id=ev.value_id
                ORDER BY s.ordinal,f.field_no'''
            def finish():
                for key,components in joints.items(): current[key]=tree.joint_value(current,components)
                return current if requested is None else {key:value for key,value in current.items() if key in requested}
            for identity,key,raw in connection.execute(query):
                if identity!=current_id:
                    if current_id is not None: yield current_id,finish()
                    current_id=identity;current={}
                if key is not None: current[key]=json.loads(raw)
            if current_id is not None: yield current_id,finish()
    def values(self):
        for _,value in self.items(): yield value


class _Details(Mapping):
    def __init__(self,index): self.index=index;self.cache=index._detail_cache;self.lock=index._detail_lock
    def __len__(self):
        self.index._check();return self.index._epoch_count
    def __iter__(self): return iter(self.index.values())
    def __getitem__(self,key):
        with self.lock:
            self.index._check()
            if key not in self.cache:
                with self.index._connect([]) as connection:
                    row=connection.execute('SELECT row_json,detail_blob FROM epochs WHERE epoch_uuid=?',(key,)).fetchone()
                    if row is None: raise KeyError(key)
                    datum,cost,reusable=self.index._metadata_decoder.decode(connection,json.loads(row[0]),row[1],
                        shared_objects=True,cache_receipt=True)
                    cost+=sys.getsizeof(key)+256
                    # Oversized uncached ancestors must not be multiplied by a
                    # second, count-only epoch cache. Charge the full reachable
                    # detail graph conservatively, including shared ancestors.
                    if not reusable or cost>DETAIL_CACHE_BYTES:
                        return copy.deepcopy(datum)
                    while self.cache and (len(self.cache)>=CACHE_SIZE or self.index._detail_cache_bytes+cost>DETAIL_CACHE_BYTES):
                        removed,_=self.cache.popitem(last=False)
                        self.index._detail_cache_bytes-=self.index._detail_cache_costs.pop(removed)
                    self.cache[key]=datum;self.index._detail_cache_costs[key]=cost
                    self.index._detail_cache_bytes+=cost
            self.cache.move_to_end(key);return copy.deepcopy(self.cache[key])
    def many(self,keys):
        """Independent full details, in key order, without per-epoch connections."""
        yield from self._many(keys)

    def projected_many(self,keys,fields):
        """Independent inline fields, retaining all ancestor integrity checks.

        Projection avoids copying unused ancestor payloads, not validating them.
        Shared decoder objects never escape through this interface.
        """
        fields=tuple(fields)
        if not fields or any(field not in {'parameters','properties','attributes'} for field in fields):
            raise ValueError('Only inline epoch fields can be projected')
        yield from self._many(keys,fields)

    def _many(self,keys,fields=None):
        keys=list(keys);result={}
        duplicate_projection=fields is not None and len(keys)!=len(set(keys))
        self.index._check()
        with self.lock:
            for key in keys:
                if key in self.cache:
                    datum=self.cache[key]
                    result[key]=copy.deepcopy(datum if fields is None else
                        {field:datum[field] for field in fields if field in datum})
        missing=[key for key in keys if key not in result]
        if missing:
            with self.index._connect(missing) as connection:
                for key,row_json,blob in connection.execute('SELECT e.epoch_uuid,e.row_json,e.detail_blob FROM scope s JOIN epochs e USING(epoch_id) ORDER BY s.ordinal'):
                    datum=self.index._metadata_decoder.decode(connection,json.loads(row_json),blob,
                        shared_objects=fields is not None)
                    result[key]=datum if fields is None else {field:datum[field] for field in fields if field in datum}
        self.index._check()
        for key in keys:
            if key not in result: raise KeyError(key)
            yield key,copy.deepcopy(result[key]) if duplicate_projection else result[key]

class _ScopedDetails(Mapping):
    def __init__(self,details,rows):
        self.details=details
        # Pin membership independently of the caller's mutable row dictionary.
        self.identities=tuple(rows);self.identity_set=frozenset(self.identities)
    def __len__(self):
        self.details.index._check();return len(self.identities)
    def __iter__(self):
        self.details.index._check();return iter(self.identities)
    def __getitem__(self,key):
        self.details.index._check()
        if key not in self.identity_set: raise KeyError(key)
        return self.details[key]


def _suggest(fields,index,ids,family,connection=None,joint_projections=None):
    # Same ranking policy as tree.suggest_fields; fetch one candidate column at
    # a time instead of retaining every epoch's complete metadata projection.
    priority={'protocol':0,'date':1,'cell type':2,'group label':3,'parameters/frequencyCutoff':4,'parameters/currentSD':5,'parameters/currentMean':6,'parameters/currentSpotSize':7,'cell':8,'parameters/useRandomSeed':9}
    if family: priority={key:i for i,key in enumerate(tree.PROTOCOL_AXES[family])}
    candidates=[]
    for field in fields:
        field.update(suggested_rank=None,suggestion_reason='')
        count=field['recorded_distinct_count'];high=count>24 or count>max(5,len(ids)*.25);field['high_cardinality']=high
        if not field['varying'] or high or field.get('grouping_role')=='technical' or field['id'] in {'epoch','block','block time','group'}: continue
        if field['id'].rsplit('/',1)[-1].lower() in {'seed','uuid','id'}: continue
        candidates.append(field)
    candidates.sort(key=lambda f:(priority.get(f['id'],20 if f['category']=='Parameters' else 30),not f.get('varies_within_cell',False),f['missing_count'],f['recorded_distinct_count'],f['id']))
    seen=set();suggestions=[]
    for field in candidates:
        key=field['id']
        if joint_projections is not None and key in joint_projections:
            signature=tuple(tree.value_key(current[key]) for current in joint_projections[key].values())
        elif connection is not None and not key.startswith('joint/'):
            # Stored value_json is already the exact canonical value_key. Use
            # the existing scope and avoid decoding/encoding every value or
            # rebuilding the temporary scope for each suggested column.
            number=connection.execute('SELECT field_no FROM fields WHERE field_id=?',(key,)).fetchone()[0]
            signature=tuple(raw if raw is not None else '__missing__' for raw, in connection.execute('''
                SELECT v.value_json FROM scope s LEFT JOIN epoch_values ev
                ON ev.epoch_id=s.epoch_id AND ev.field_no=? LEFT JOIN field_values v USING(value_id)
                ORDER BY s.ordinal''',(number,)))
        else:
            signature=tuple(tree.value_key(current[key]) if key in current else '__missing__' for current in index.values(ids,fields=[key]).values())
        if signature in seen: continue
        if family and key.startswith('metadata/block/parameters/') and 'parameters/'+key.rsplit('/',1)[-1] in {f['id'] for f in candidates}: continue
        if not family or key not in priority: seen.add(signature)
        field['suggested_rank']=len(suggestions);field['suggestion_reason']=f"{field['recorded_distinct_count']} recorded values across {field['count']} epochs"
        if field.get('varies_within_cell'): field['suggestion_reason']+='; varies within cells'
        if field['missing_count']: field['suggestion_reason']+=f"; {field['missing_count']} missing stay visible"
        suggestions.append(key)
        if len(suggestions)==6: break
    return suggestions
