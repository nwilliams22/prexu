import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

from prepare_bundle import stage


class BundleGraphTests(unittest.TestCase):
    def test_external_library_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'prefix/lib').mkdir(parents=True)
            (root / 'external.dylib').touch()
            (root / 'prefix/lib/libmpv.dylib').symlink_to(root / 'external.dylib')
            with self.assertRaisesRegex(ValueError, 'Non-source-built'):
                stage(root / 'prefix', root / 'stage')

    def test_versioned_file_uses_install_id_and_closes_dependency_graph(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            lib = root / 'prefix/lib'
            lib.mkdir(parents=True)
            (lib / 'libmpv.2.dylib').touch()
            (lib / 'libmpv.dylib').symlink_to('libmpv.2.dylib')
            (lib / 'libavutil.59.39.100.dylib').touch()
            (lib / 'libavutil.59.dylib').symlink_to('libavutil.59.39.100.dylib')

            def run(*args):
                path = Path(args[-1])
                name = 'libmpv.2.dylib' if 'mpv' in path.name else 'libavutil.59.dylib'
                if args[0] == 'lipo':
                    return 'arm64'
                if args[1] == '-l':
                    return 'Load command 0\n          cmd LC_RPATH\n         path /build/machine/lib (offset 12)'
                if args[1] == '-D':
                    return f'{path}:\n@rpath/{name}'
                deps = [f'@rpath/{name}', '/usr/lib/libSystem.B.dylib']
                if 'mpv' in name:
                    deps.append('@rpath/libavutil.59.dylib')
                return str(path) + ':\n' + '\n'.join('  ' + d + ' (compatibility version 1)' for d in deps)

            with patch('prepare_bundle.run', side_effect=run), patch('prepare_bundle.subprocess.run') as command:
                staged = stage(root / 'prefix', root / 'stage')
            self.assertTrue(any('-delete_rpath' in c.args[0] for c in command.call_args_list))
            self.assertEqual({p.name for p in staged}, {'libmpv.2.dylib', 'libavutil.59.dylib'})

    def test_wrong_architecture_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'prefix/lib').mkdir(parents=True)
            (root / 'prefix/lib/libmpv.dylib').touch()
            with patch('prepare_bundle.run', return_value='x86_64 arm64'):
                with self.assertRaisesRegex(ValueError, 'Not arm64-only'):
                    stage(root / 'prefix', root / 'stage')


if __name__ == '__main__':
    unittest.main()
