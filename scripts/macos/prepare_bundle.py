#!/usr/bin/env python3
"""Stage a closed, arm64-only dylib graph with relocatable load commands."""
import json
import os
from pathlib import Path
import shutil
import subprocess


def run(*args):
    return subprocess.check_output(args, text=True).strip()


def dependencies(path):
    return [line.strip().split(' (', 1)[0]
            for line in run('otool', '-L', str(path)).splitlines()[1:]]


def system(path):
    return path.startswith(('/usr/lib/', '/System/Library/'))


def stage(prefix, destination):
    prefix = prefix.resolve()
    destination.mkdir(parents=True, exist_ok=False)
    pending = [prefix / 'lib/libmpv.dylib']
    staged = {}
    while pending:
        source = pending.pop().resolve(strict=True)
        if source in staged:
            continue
        if not source.is_relative_to(prefix):
            raise ValueError(f'Non-source-built dependency: {source}')
        if run('lipo', '-archs', str(source)) != 'arm64':
            raise ValueError(f'Not arm64-only: {source}')
        install_id = run('otool', '-D', str(source)).splitlines()[1].strip()
        dest = destination / Path(install_id).name
        if dest in staged.values():
            raise ValueError(f'Dylib basename collision: {dest}')
        shutil.copy2(source, dest)
        dest.chmod(0o755)
        staged[source] = dest
        for dep in dependencies(source):
            if system(dep):
                continue
            if dep.startswith('@rpath/'):
                resolved = prefix / 'lib' / dep.removeprefix('@rpath/')
            elif dep.startswith('@loader_path/'):
                resolved = source.parent / dep.removeprefix('@loader_path/')
            elif dep.startswith('/'):
                resolved = Path(dep)
            else:
                raise ValueError(f'Unsupported dependency: {dep}')
            pending.append(resolved)
    for source, dest in staged.items():
        for dep in dependencies(source):
            if not system(dep):
                subprocess.run(['install_name_tool', '-change', dep,
                                '@rpath/' + Path(dep).name, str(dest)], check=True)
        commands = run('otool', '-l', str(dest))
        for line in commands.splitlines():
            if line.strip().startswith('path '):
                rpath = line.strip().split(' (offset', 1)[0][5:]
                subprocess.run(['install_name_tool', '-delete_rpath', rpath, str(dest)], check=True)
        subprocess.run(['install_name_tool', '-id', '@rpath/' + dest.name,
                        '-add_rpath', '@loader_path', str(dest)], check=True)
        subprocess.run(['codesign', '--force', '--sign', '-', str(dest)], check=True)
    return list(staged.values())


if __name__ == '__main__':
    prefix = Path(os.environ['MPV_SOURCE'])
    dest = Path('src-tauri/macos-media').resolve()
    libraries = stage(prefix, dest)
    # Link through the exact same staged, fixed-up library that will be bundled.
    mpv_name = Path(run('otool', '-D', str(prefix / 'lib/libmpv.dylib')).splitlines()[1].strip()).name
    if mpv_name != 'libmpv.dylib':
        (dest / 'libmpv.dylib').symlink_to(mpv_name)
    config = {'bundle': {
        'createUpdaterArtifacts': False,
        'macOS': {'minimumSystemVersion': '13.0', 'signingIdentity': '-',
                  'hardenedRuntime': False,
                  'frameworks': [str(p) for p in libraries]},
        'resources': {str(prefix / 'provenance'): 'media-provenance'},
    }}
    Path('src-tauri/macos-media.conf.json').write_text(json.dumps(config, indent=2) + '\n')
