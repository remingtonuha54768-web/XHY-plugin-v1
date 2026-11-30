"""Trusted F2 bootstrap. Python starts with -I -S -B; business exports operations."""
from pathlib import Path
import importlib.util
import hashlib
import sys

framework = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('xhy_bus', framework / 'packages/sdk-python/xhy_bus.py')
sdk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sdk)
boot = sdk.parse_json(Path(sys.argv[1]).read_text(encoding='utf-8'))
client = sdk.WorkerClient(sdk.ProtocolSession('worker', boot['correlation'], boot['pin']), sys.stdin.buffer, sys.stdout.buffer)
code = 0
try:
    root = Path(boot['packageRoot'])
    if hashlib.sha256(Path(sys.executable).read_bytes()).hexdigest() != boot['runtime']['sha256']:
        raise sdk.FrameworkError('versionMismatch', 'Interpreter changed', 'handshake')
    for name, expected in boot['files'].items():
        file = root / name
        if file.is_symlink() or hashlib.sha256(file.read_bytes()).hexdigest() != expected:
            raise sdk.FrameworkError('versionMismatch', 'Package changed', 'handshake')
    call = client.start()
    sys.path.insert(0, str(root))  # Only this frozen module's prepacked dependencies, never cwd or site-packages.
    spec = importlib.util.spec_from_file_location('xhy_module', root / boot['entry'])
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    operation = getattr(module, call['operation'], None)
    if not callable(operation):
        raise sdk.FrameworkError('manifestInvalid', 'Operation export missing', 'initialize')
    artifacts = []

    class Context:
        services = call.get('services', [])

        def service(self, handle, value, effect_id=None):
            return client.service(handle, value, effect_id)

        def progress(self, completed, total):
            client.progress(completed, total)

        def artifact(self, metadata):
            ref = client.artifact(metadata)
            artifacts.append(ref)
            return ref

    output = operation(call['input'], call.get('config', {}), Context())
    client.result(output, artifacts)
except sdk.Cancelled:
    client.cancelled()
except BaseException as error:
    code = 1
    try:
        client.error(error)
    except Exception:
        pass
finally:
    client.close()
sys.exit(code)
