"""Independent stdlib-only library oracle checks; no scientific/native execution."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

from tools.organization_e2e_readback import verify_library_source

PROJECT = '11111111-2222-4333-8444-555555555555'
LIBRARY = '66666666-7777-4888-9999-aaaaaaaaaaaa'


class ReadbackLibraryTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='disco-readback-library-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.projects = self.root / 'projects'
        self.project = self.projects / 'synthetic-project'
        self.library = self.projects / 'recordings'
        self.content = b'inert synthetic source bytes'
        self.sha = hashlib.sha256(self.content).hexdigest()
        self.directory = self.library / self.sha
        self.source = self.directory / 'synthetic.h5'
        self.project.mkdir(parents=True)
        self.directory.mkdir(parents=True)
        self.source.write_bytes(self.content)
        self.project_value = {'format': 'recording-project', 'version': 1, 'project_uuid': PROJECT}
        self.marker = {'format': 'disco-recording-library', 'version': 1, 'library_uuid': LIBRARY}
        self.entry = {'path': 'recordings/' + self.sha + '/synthetic.h5', 'owner_kind': 'library',
                      'owner_library_uuid': LIBRARY,
                      'consumers': [{'project_uuid': PROJECT, 'project_directory': self.project.name}]}
        self.registry = {'format': 'disco-managed-recordings', 'version': 2, 'recordings': {self.sha: self.entry}}
        self.write_metadata()

    def write_metadata(self):
        for file, value in ((self.project / 'project.json', self.project_value),
                            (self.library / '.disco-library.json', self.marker),
                            (self.projects / '.disco-recordings.json', self.registry)):
            file.write_text(json.dumps(value))

    def check(self, **changes):
        return verify_library_source(**{'projects_root': self.projects, 'project_root': self.project,
                                        'project_uuid': PROJECT, 'source_sha256': self.sha, **changes})

    def test_valid_sibling_library_is_not_inside_the_project(self):
        self.assertFalse(self.source.is_relative_to(self.project), 'Old project containment must reject this valid library')
        self.assertEqual(self.check(), (self.source, LIBRARY))

    def test_wrong_project_and_source_identity_are_refused(self):
        for changes in ({'project_uuid': LIBRARY}, {'source_sha256': '0' * 64},
                        {'source_sha256': '../escape'}, {'project_root': self.projects}):
            with self.subTest(changes=changes), self.assertRaises((AssertionError, OSError)):
                self.check(**changes)

    def test_metadata_mismatches_are_refused(self):
        for value, key, altered in (
            (self.project_value, 'project_uuid', LIBRARY), (self.project_value, 'version', True),
            (self.marker, 'library_uuid', 'not-a-uuid'), (self.registry, 'version', 1),
            (self.entry, 'owner_library_uuid', PROJECT), (self.entry, 'owner_kind', 'project'),
            (self.entry, 'path', '../outside/synthetic.h5'),
            (self.entry, 'path', 'synthetic-project/raw-uploads/synthetic.h5'),
            (self.entry, 'consumers', []),
            (self.entry, 'consumers', [{'project_uuid': LIBRARY, 'project_directory': self.project.name}]),
            (self.entry, 'consumers', [{'project_uuid': PROJECT, 'project_directory': 'another-project'}]),
        ):
            with self.subTest(key=key, altered=altered):
                original = value[key]
                value[key] = altered
                self.write_metadata()
                with self.assertRaises(AssertionError):
                    self.check()
                value[key] = original
        self.write_metadata()
        self.check()

    def test_symlinks_at_every_library_component_are_refused(self):
        for file in (self.project / 'project.json', self.library / '.disco-library.json',
                     self.projects / '.disco-recordings.json', self.source, self.directory,
                     self.library, self.project, self.projects):
            with self.subTest(file=file):
                target = self.root / 'linked-target'
                file.rename(target)
                file.symlink_to(target)
                try:
                    with self.assertRaises(AssertionError):
                        self.check()
                finally:
                    file.unlink()
                    target.rename(file)

    def test_source_hash_and_hard_link_are_refused(self):
        self.source.write_bytes(b'changed bytes')
        with self.assertRaisesRegex(AssertionError, 'sealed input'):
            self.check()
        self.source.write_bytes(self.content)
        (self.root / 'linked-source').hardlink_to(self.source)
        with self.assertRaisesRegex(AssertionError, 'hard-linked'):
            self.check()


if __name__ == '__main__':
    unittest.main()
