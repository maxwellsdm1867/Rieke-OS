"""Read a bounded diagnostic snapshot through owned, no-follow directory handles.

Stdlib only. Raw bytes return privately to the Node collector for classification;
the collector never copies free-form text into its public receipt.
"""
import base64
import errno
import hashlib
import json
import os
from pathlib import PurePosixPath
import re
import stat
import sys

UUID = r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
FILES = re.compile(r'(?:logs/app-jobs/(?:' + UUID + r'\.(?:json|log)|progress/' + UUID +
                   r'\.json)|logs/imports/' + UUID + r'\.(?:json|traceback\.txt))\Z')


def read_snapshot(request):
    handles = []
    try:
        if sys.platform not in ('darwin', 'linux'):
            raise ValueError('Unsupported descriptor-relative filesystem')
        if set(request) != {'fixture_root', 'project_path', 'relative_path', 'tail'}:
            raise ValueError('Unsupported request')
        root, project, relative = (request[key] for key in ('fixture_root', 'project_path', 'relative_path'))
        if not all(isinstance(value, str) for value in (root, project, relative)) or type(request['tail']) is not bool:
            raise ValueError('Malformed request')
        if not os.path.isabs(root) or os.path.normpath(root) != root or not os.path.isabs(project) or os.path.normpath(project) != project:
            raise ValueError('Canonical absolute paths required')
        if not PurePosixPath(root).name.startswith('rieke-packaged-ui-e2e-startup-quit-'):
            raise ValueError('Synthetic fixture required')
        project_parts = PurePosixPath(project).relative_to(root).parts
        if len(project_parts) < 3 or project_parts[:2] != ('home', 'projects') or not FILES.fullmatch(relative):
            raise ValueError('Unrelated diagnostic path')
        directory_flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
        current = os.open('/', directory_flags)
        handles.append(current)
        for part in PurePosixPath(root).parts[1:]:
            current = os.open(part, directory_flags, dir_fd=current)
            handles.append(current)
        if os.fstat(current).st_uid != os.getuid():
            raise ValueError('Fixture owner differs')
        file_parts = PurePosixPath(relative).parts
        for part in (*project_parts, *file_parts[:-1]):
            current = os.open(part, directory_flags, dir_fd=current)
            handles.append(current)
            if os.fstat(current).st_uid != os.getuid():
                raise ValueError('Diagnostic directory owner differs')
        file = os.open(file_parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=current)
        handles.append(file)
        before = os.fstat(file)
        if not stat.S_ISREG(before.st_mode) or before.st_uid != os.getuid() or before.st_nlink != 1:
            raise ValueError('Diagnostic file is not an owned regular file with one hard link')
        limit = 16384 if request['tail'] else 65536
        start = max(0, before.st_size - limit) if request['tail'] else 0
        content = os.pread(file, min(before.st_size, limit), start)
        after = os.fstat(file)
        return {'status': 'captured', 'relative_path': relative, 'source_bytes': before.st_size,
                'captured_bytes': len(content), 'captured_sha256': hashlib.sha256(content).hexdigest(),
                'sample': 'tail' if request['tail'] else 'whole', 'truncated': before.st_size > limit,
                'changed_during_read': (after.st_size, after.st_mtime_ns) != (before.st_size, before.st_mtime_ns),
                'content_base64': base64.b64encode(content).decode('ascii')}
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as error:
        missing = isinstance(error, OSError) and error.errno == errno.ENOENT
        return {'status': 'missing' if missing else 'refused',
                'reason': 'owned-file-absent' if missing else 'owned-descriptor-read-refused'}
    finally:
        for handle in reversed(handles):
            os.close(handle)


if __name__ == '__main__':
    try:
        request = json.load(sys.stdin)
        result = read_snapshot(request)
    except (ValueError, TypeError):
        result = {'status': 'refused', 'reason': 'malformed-reader-request'}
    print(json.dumps(result))
