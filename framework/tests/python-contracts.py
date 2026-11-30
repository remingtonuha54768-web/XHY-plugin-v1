"""Run shared wire contracts in isolated Python. No repository or site-package imports."""
from pathlib import Path
import importlib.util
import io
import json

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('xhy_bus', root / 'packages/sdk-python/xhy_bus.py')
sdk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sdk)
vectors = sdk.parse_json((root / 'contracts/protocol-vectors.json').read_text(encoding='utf-8'))


def rejects(work, code):
    try:
        work()
    except sdk.FrameworkError as error:
        assert error.code == code, (error.code, code)
    else:
        raise AssertionError('Expected ' + code)


def frames(vector):
    decoder, values = sdk.FrameDecoder(vector.get('maxBytes', sdk.MAX_FRAME_BYTES)), []
    chunks = [bytes.fromhex(h) for h in vector['hexChunks']] if 'hexChunks' in vector else [v.encode('utf-8') for v in vector['chunks']]
    def run():
        for chunk in chunks:
            decoder.push(chunk, values.append)
        decoder.finish()
    if vector['accept']:
        run(); assert values == vector['values'], vector['name']
    else:
        rejects(run, 'protocolViolation')
    assert decoder.buffered_bytes == 0
    return vector['name']


def session(vector):
    peers = {role: sdk.ProtocolSession(role, vectors['correlation'], vectors['pin']) for role in ['host', 'worker']}
    for step in vector['steps']:
        if 'inject' in step:
            peer = peers[step['inject']['receiver']]; before = peer.snapshot
            rejects(lambda: peer.receive(step['inject']['message']), step['reject'])
            assert peer.snapshot == before
            continue
        sender, receiver = peers[step['sender']], peers['host' if step['sender'] == 'worker' else 'worker']
        if 'reject' in step:
            before = [sender.snapshot, receiver.snapshot]
            rejects(lambda: sender.send(step['type'], step['payload']), step['reject'])
            raw = {**vectors['correlation'], 'protocol': sdk.PROTOCOL, 'sequence': receiver.snapshot['received'] + 1,
                   'type': step['type'], 'payload': step['payload']}
            rejects(lambda: receiver.receive(raw), step['reject'])
            assert [sender.snapshot, receiver.snapshot] == before
            continue
        decoder = sdk.FrameDecoder()
        decoder.push(sdk.encode_frame(sender.send(step['type'], step['payload'])), receiver.receive); decoder.finish()
    return {'name': vector['name'], 'host': peers['host'].snapshot, 'worker': peers['worker'].snapshot}


def sdk_checks():
    for value in [float('nan'), float('inf'), 10**1000, object(), {1: 'not string'}, '\ud800']:
        rejects(lambda: sdk.encode_frame(value), 'inputInvalid')
    cyclic = []; cyclic.append(cyclic)
    rejects(lambda: sdk.encode_frame(cyclic), 'inputInvalid')
    rejects(lambda: sdk.encode_frame({'text': 'a' * sdk.MAX_FRAME_BYTES}), 'protocolViolation')
    peer = sdk.ProtocolSession('worker', vectors['correlation'], vectors['pin'])
    channel = sdk.Channel(peer, io.BytesIO(b''), io.BytesIO())
    rejects(channel.receive, 'protocolViolation'); assert channel.closed
    rejects(lambda: channel.send('hello', {**peer.pin, 'features': []}), 'protocolViolation')
    for size in [0, 1, sdk.MAX_FRAME_BYTES + 1, True]:
        rejects(lambda: sdk.FrameDecoder(size), 'inputInvalid')
    assert sdk.public_error(ValueError('secret-token'))['code'] == 'workerCrashed'
    assert 'secret-token' not in json.dumps(sdk.public_error(ValueError('secret-token')))
    # Schema integers must never accept Python's bool-as-int shortcut.
    value = {**vectors['correlation'], 'protocol': sdk.PROTOCOL, 'sequence': True, 'type': 'hello', 'payload': {**vectors['pin'], 'features': []}}
    rejects(lambda: sdk.ProtocolSession('host', vectors['correlation'], vectors['pin']).receive(value), 'protocolViolation')
    # Short writes are completed on the same stream; a failed stream is never replayed.
    class ShortWriter(io.BytesIO):
        def write(self, value):
            return super().write(value[:7])
    writer = ShortWriter(); peer = sdk.ProtocolSession('worker', vectors['correlation'], vectors['pin'])
    channel = sdk.Channel(peer, io.BytesIO(), writer); channel.send('hello', {**peer.pin, 'features': []})
    assert sdk.parse_json(writer.getvalue().decode())['type'] == 'hello'
    class BrokenWriter(io.BytesIO):
        def write(self, value):
            raise OSError('synthetic private details')
    peer = sdk.ProtocolSession('worker', vectors['correlation'], vectors['pin'])
    channel = sdk.Channel(peer, io.BytesIO(), BrokenWriter())
    rejects(lambda: channel.send('hello', {**peer.pin, 'features': []}), 'protocolViolation'); assert channel.closed
    # Every shipped keyword is checked; an unsupported schema cannot silently weaken the SDK.
    try:
        sdk._CONTRACT._check({'inventedKeyword': True})
    except ValueError:
        pass
    else:
        raise AssertionError('Unknown schema keyword accepted')
    peers = {role: sdk.ProtocolSession(role, vectors['correlation'], vectors['pin']) for role in ['host', 'worker']}
    host, worker = peers['host'], peers['worker']
    host.receive(worker.send('hello', {**worker.pin, 'features': sdk.FEATURES}))
    worker.receive(host.send('ready', {'features': sdk.FEATURES}))
    worker.receive(host.send('invoke', {'operation': 'echo', 'input': {}, 'services': [
        {'serviceHandle': 'read', 'interface': 'test.read/v1', 'operation': 'read', 'effect': 'none'}]}))
    for i in range(sdk.MAX_REQUESTS):
        request_id = 'request-' + str(i)
        host.receive(worker.send('service.request', {'requestId': request_id, 'serviceHandle': 'read', 'input': None}))
        worker.receive(host.send('service.response', {'requestId': request_id, 'status': 'ok', 'output': None}))
    rejects(lambda: worker.send('service.request', {'requestId': 'overflow', 'serviceHandle': 'read', 'input': None}), 'protocolViolation')
    return 'passed'


print(json.dumps({'frames': [frames(v) for v in vectors['frames']], 'sessions': [session(v) for v in vectors['sessions']],
                  'sdkChecks': sdk_checks()}, ensure_ascii=False, separators=(',', ':')))
