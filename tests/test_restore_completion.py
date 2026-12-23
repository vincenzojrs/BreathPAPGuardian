"""Only an operation that actually finished may replace the active archive."""
from pathlib import Path
import tempfile
import unittest

from portable_backup import export_zip, restore_zip
from portable_store import PortableStore


class RestoreCompletionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.archive = self.open()

    def open(self, name='mac'):
        store = PortableStore(self.root / name, self.root / (name + '-shared'))
        self.addCleanup(store.close)
        return store

    def reopen(self):
        self.archive.close()
        self.archive = self.open()

    def restore(self, marker, finish=True):
        self.archive.begin('restore')
        self.archive.batch({'put': [['markers', {'id': marker}]]})
        if finish:
            self.archive.end()
        else:
            self.archive.pause()

    def accepted_restore(self):
        self.restore('valid')
        self.archive.accept_restore()
        return self.archive.publish()['base']

    def discard_to_recovery(self):
        before = {r['id'] for r in self.archive.recoveries()}
        self.archive.discard()
        (name,) = {r['id'] for r in self.archive.recoveries()} - before
        return name

    def assert_not_activatable(self, state):
        self.assertFalse(state['complete'])
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            self.archive.accept_restore()
        with self.assertRaisesRegex(ValueError, 'before backup'):
            export_zip(self.archive, self.root / 'partial.bpg.zip')
        self.assertFalse((self.root / 'partial.bpg.zip').exists())

    def forget_finished_flag(self, path):
        """Reproduce a file written before the flag existed: inherited complete=1."""
        with self.archive.connect(path) as db:
            db.execute("DELETE FROM meta WHERE key='finished'")
            db.execute("INSERT OR REPLACE INTO meta VALUES ('complete','1')")

    def test_second_interrupted_restore_cannot_be_activated(self):
        version = self.accepted_restore()
        self.restore('partial', finish=False)
        self.reopen()
        self.assert_not_activatable(self.archive.preview_pending())
        self.archive.discard()
        self.assertEqual(self.archive.records('markers'), [{'id': 'valid'}])
        self.assertEqual(self.archive.latest(), version)

    def test_interrupted_restore_after_a_zip_restore_cannot_be_activated(self):
        source = self.open('source')
        source.batch({'put': [['markers', {'id': 'valid'}]]})
        export_zip(source, self.root / 'full.bpg.zip')
        restore_zip(self.archive, self.root / 'full.bpg.zip')
        self.archive.accept_restore()
        self.restore('partial', finish=False)
        self.assert_not_activatable(self.archive.preview_pending())

    def test_discarded_partial_restore_stays_incomplete_when_recovered(self):
        self.restore('partial', finish=False)
        name = self.discard_to_recovery()
        self.assert_not_activatable(self.archive.restore_recovery(name))

    def test_paused_import_preview_is_not_a_full_backup(self):
        self.accepted_restore()
        self.archive.begin('import')
        self.archive.batch({'put': [['markers', {'id': 'half'}]]})
        self.archive.pause()
        self.archive.preview_pending()
        with self.assertRaisesRegex(ValueError, 'before backup'):
            export_zip(self.archive, self.root / 'partial.bpg.zip')

    def test_active_archive_never_carries_a_finished_flag(self):
        """A later copy could keep it after a crash or an older version's restore."""
        def flag():
            with self.archive.connect() as db:
                return self.archive.meta(db, 'finished')

        self.accepted_restore()
        self.assertEqual(flag(), '0')
        self.archive.begin('import')
        self.archive.batch({'put': [['markers', {'id': 'imported'}]]})
        self.archive.end()
        self.assertEqual(flag(), '0')

    def test_backup_of_an_incomplete_preview_says_how_to_proceed(self):
        self.restore('partial', finish=False)
        self.archive.preview_pending()
        with self.assertRaisesRegex(ValueError, 'Return to the previous archive'):
            export_zip(self.archive, self.root / 'partial.bpg.zip')

    def test_resumed_import_does_not_keep_an_older_finished_flag(self):
        self.archive.begin('import')
        self.archive.pause()
        with self.archive.connect(self.archive.pending) as db:
            db.execute("UPDATE meta SET value='1' WHERE key='finished'")
        self.archive.begin('import')
        self.assertFalse(self.archive.status()['complete'])

    def test_copy_of_an_active_archive_can_be_restored(self):
        self.accepted_restore()
        self.restore('newer')
        self.archive.accept_restore()
        def holds_valid(name):
            with self.archive.connect(self.archive.local / 'recovery' / name) as db:
                return db.execute("SELECT 1 FROM records WHERE id='valid'").fetchone()

        name = next(r['id'] for r in self.archive.recoveries() if holds_valid(r['id']))
        self.forget_finished_flag(self.archive.local / 'recovery' / name)
        self.assertTrue(self.archive.restore_recovery(name)['complete'])
        self.archive.accept_restore()
        self.assertEqual(self.archive.records('markers'), [{'id': 'valid'}])

    def test_discarded_finished_restore_can_still_be_recovered(self):
        self.restore('finished')
        name = self.discard_to_recovery()
        self.assertTrue(self.archive.restore_recovery(name)['complete'])
        self.archive.accept_restore()
        self.assertEqual(self.archive.records('markers'), [{'id': 'finished'}])

    def test_pending_restore_from_an_older_version_is_not_trusted(self):
        self.restore('unknown', finish=False)
        self.forget_finished_flag(self.archive.pending)
        self.reopen()
        self.assert_not_activatable(self.archive.preview_pending())

    def test_recovery_of_a_restore_from_an_older_version_is_not_trusted(self):
        self.restore('unknown', finish=False)
        name = self.discard_to_recovery()
        self.forget_finished_flag(self.archive.local / 'recovery' / name)
        self.assert_not_activatable(self.archive.restore_recovery(name))


if __name__ == '__main__':
    unittest.main()
