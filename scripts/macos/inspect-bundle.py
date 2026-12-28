#!/usr/bin/env python3
"""Fail closed on external dylibs, architecture, signing, and media license mode."""
import ctypes
import json
import re
from pathlib import Path
import subprocess
import sys
from prepare_bundle import dependencies, run, system


def inspect(app, evidence):
    frameworks = app / 'Contents/Frameworks'
    binary = app / 'Contents/MacOS/prexu'
    evidence.mkdir(parents=True, exist_ok=True)
    libraries = sorted(frameworks.glob('*.dylib'))
    assert any(p.name.startswith('libmpv.') for p in libraries), 'Missing bundled libmpv'
    records = []
    for path in [binary, *libraries]:
        assert run('lipo', '-archs', str(path)) == 'arm64', path
        records.append(run('otool', '-L', str(path)))
        commands = run('otool', '-l', str(path))
        for block in commands.split('Load command ')[1:]:
            if 'cmd LC_BUILD_VERSION' in block or 'cmd LC_VERSION_MIN_MACOSX' in block:
                minimum = re.search(r'\b(?:minos|version) (\d+)\.(\d+)', block)
                assert minimum, block
                assert tuple(map(int, minimum.groups())) <= (13, 0), (path, minimum[0])
        for line in commands.splitlines():
            if line.strip().startswith('path '):
                rpath = line.strip().split(' (offset', 1)[0][5:]
                assert rpath in ('@loader_path', '@executable_path/../Frameworks'), rpath
        for dep in dependencies(path):
            if system(dep):
                continue
            assert dep.startswith('@rpath/'), (path, dep)
            assert (frameworks / dep.removeprefix('@rpath/')).is_file(), dep
        subprocess.run(['codesign', '--verify', '--strict', str(path)], check=True)
        signature = subprocess.run(['codesign', '-dvv', str(path)], capture_output=True,
                                   text=True, check=True).stderr
        assert 'Signature=adhoc' in signature, signature
        records.append(signature)
    assert '@rpath/libmpv.' in records[0], 'Executable does not link bundled mpv'
    subprocess.run(['codesign', '--verify', '--deep', '--strict', str(app)], check=True)
    (evidence / 'dependencies-signatures.txt').write_text('\n\n'.join(records))
    licenses = []
    for name in ['avutil', 'swresample', 'swscale', 'avcodec', 'avformat', 'avfilter']:
        library = next(frameworks.glob(f'lib{name}.*.dylib'))
        loaded = ctypes.CDLL(str(library))
        fn = getattr(loaded, f'{name}_license')
        fn.restype = ctypes.c_char_p
        license_text = fn().decode()
        assert 'LGPL' in license_text, (library, license_text)
        fn = getattr(loaded, f'{name}_configuration')
        fn.restype = ctypes.c_char_p
        config = fn().decode()
        assert '--disable-gpl' in config and '--disable-nonfree' in config, config
        licenses.append(f'{library.name}: {license_text}\n{config}')
        if name == 'avcodec':
            # The built-in "av1" decoder cannot decode in software, so its
            # presence proves nothing; require dav1d by name.
            loaded.avcodec_find_decoder_by_name.argtypes = [ctypes.c_char_p]
            loaded.avcodec_find_decoder_by_name.restype = ctypes.c_void_p
            assert loaded.avcodec_find_decoder_by_name(b'libdav1d'), 'Missing AV1 software decoder'
    mpv = ctypes.CDLL(str(next(frameworks.glob('libmpv.*.dylib'))))
    mpv.mpv_client_api_version.restype = ctypes.c_ulong
    assert mpv.mpv_client_api_version() >> 16 == 2
    mpv.mpv_create.restype = ctypes.c_void_p
    handle = mpv.mpv_create()
    assert handle
    mpv.mpv_set_option_string.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_char_p]
    assert mpv.mpv_set_option_string(handle, b'ao', b'null') == 0
    assert mpv.mpv_set_option_string(handle, b'vo', b'null') == 0
    assert mpv.mpv_set_option_string(handle, b'config', b'no') == 0
    mpv.mpv_initialize.argtypes = [ctypes.c_void_p]
    assert mpv.mpv_initialize(handle) == 0, 'Bundled mpv failed to initialize'
    mpv.mpv_terminate_destroy.argtypes = [ctypes.c_void_p]
    mpv.mpv_terminate_destroy(handle)
    provenance = app / 'Contents/Resources/media-provenance'
    options = json.loads((provenance / 'mpv-0.39.0-options.json').read_text())
    assert next(o['value'] for o in options if o['name'] == 'gpl') is False
    licenses.append('mpv: gpl=false; bundled API 2.x loaded and initialized (null audio/video)')
    (evidence / 'media-runtime.txt').write_text('\n\n'.join(licenses) + '\n')


if __name__ == '__main__':
    inspect(Path(sys.argv[1]).resolve(), Path(sys.argv[2]))
