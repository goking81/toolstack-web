"""核对本地或从发行页重新下载的 ZIP。传入 ZIP 路径，同目录应有 .sha256。"""
import hashlib
from pathlib import Path
import sys
import zipfile


def verify(path):
    root = Path(__file__).resolve().parent
    checksum = hashlib.sha256(path.read_bytes()).hexdigest()
    if path.with_suffix('.zip.sha256').read_text(encoding='utf-8').split() != [checksum, path.name]:
        raise ValueError("发行包 SHA-256 不匹配")
    files = ['README.md', 'requirements-capture.txt', 'LICENSE.xiaoer', 'check.cmd', 'start.cmd',
             'setup.ps1', 'install.ps1', 'config.ps1', 'update.ps1', 'start.ps1',
             'receiver.py', 'shared_queue.py', 'processor.py', 'capture.py', 'stars.py',
             'skills/toolstack-setup/SKILL.md', 'skills/toolstack-setup/agents/openai.yaml']
    files += ['extension/' + name for name in (
        'manifest.json', 'background.js', 'options.html', 'options.js', 'options.css',
        'toast.svg', 'toast16.png', 'toast32.png', 'toast48.png', 'toast128.png')]
    expected = {'collector/' + name: root / name for name in files}
    expected['Install.cmd'] = root / 'Install.cmd'
    with zipfile.ZipFile(path) as archive:
        if sorted(archive.namelist()) != sorted(expected):
            raise ValueError("文件缺失、重复或含有未授权内容")
        for name, source in expected.items():
            content = archive.read(name)
            original = source.read_bytes()
            if source.suffix in ('.ps1', '.cmd', '.py', '.js', '.html', '.css', '.json', '.md', '.yaml'):
                content = content.replace(b'\r\n', b'\n')
                original = original.replace(b'\r\n', b'\n')
            if content != original:
                raise ValueError(f"与仓库内容不一致：{name}")
    print(f"通过：{len(expected)} 个发行文件与源码一致，SHA-256 {checksum}")


if __name__ == '__main__':
    verify(Path(sys.argv[1]))
