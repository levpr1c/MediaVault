# -*- mode: python ; coding: utf-8 -*-
"""MediaVault v1.4.0 — PyInstaller spec."""

from PyInstaller.building.datastruct import Tree
from PyInstaller.utils.hooks import collect_submodules

a = Analysis(
    ['src/web_app.py'],
    pathex=['src'],
    binaries=[],
    datas=[
        Tree('static', excludes=['**/AGENTS.md']),
        Tree('templates', excludes=['**/AGENTS.md']),
    ],
    hiddenimports=[
        'PIL._tkinter_finder',
    ] + collect_submodules('keyring.backends') + collect_submodules('bs4') + collect_submodules('lxml'),
    hookspath=[],
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.zipfiles,
    a.datas,
    name='mediavault',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=True,
    disable_windowed_traceback=False,
)
