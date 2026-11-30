"""Synthetic fixture, launched with -I -S -B and an explicit packaged SDK path."""
from pathlib import Path
import importlib.util
import hashlib
import json
import sys

spec = importlib.util.spec_from_file_location('xhy_bus', Path(__file__).resolve().parents[2] / 'packages/sdk-python/xhy_bus.py')
sdk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sdk)
boot = sdk.parse_json(sys.argv[1])
client = sdk.WorkerClient(sdk.ProtocolSession('worker', boot['correlation'], boot['pin']), sys.stdin.buffer, sys.stdout.buffer)
try:
    invocation = client.start(sdk.FEATURES, sdk.FEATURES)
    if boot['mode'] == 'malformed':
        sys.stdout.buffer.write(b'{invalid}\n'); sys.stdout.buffer.flush()
    elif boot['mode'] == 'old-attempt':
        frame = {**boot['correlation'], 'attemptId': 'retired', 'protocol': sdk.PROTOCOL, 'sequence': 2,
                 'type': 'progress', 'payload': {'completed': 1, 'total': 1}}
        sys.stdout.buffer.write(sdk.encode_frame(frame)); sys.stdout.buffer.flush()
    elif boot['mode'] == 'error':
        raise ValueError('secret-token-from-synthetic-worker')
    elif boot['mode'] in ('unknown', 'cancel'):
        client.service('write-1', {'intent': 'synthetic-only'}, 'effect-1')
        raise AssertionError('Expected error or cancellation')
    else:
        value = invocation['input']
        if type(value.get('text')) is not str or type(value.get('sourceId')) is not str:
            raise sdk.FrameworkError('inputInvalid', 'Expected string input', 'invoke')
        output = client.service('read-1', value)['output']
        content = (output['text'] + '\n' + output['sourceId'] + '\n').encode('utf-8')
        Path('stage').mkdir()
        with Path('stage/output.txt').open('xb') as file:
            file.write(content)
        artifact = client.artifact({'path': 'stage/output.txt', 'sha256': hashlib.sha256(content).hexdigest(),
                                    'bytes': len(content), 'mediaType': 'text/plain'})
        client.progress(1, 1); client.result(output, [artifact])
except sdk.Cancelled:
    client.cancelled('synthetic cancellation')
except Exception as error:
    client.error(error)
finally:
    client.close()
