"""xhy-bus/1 transport SDK. Standard library only; no execution or persistence provider."""
from copy import deepcopy
from pathlib import Path
import json
import math
import re

PROTOCOL = 'xhy-bus/1'
FEATURES = ['services/1', 'artifacts/1', 'effects/1']
MAX_FRAME_BYTES = 1024 * 1024
MAX_PENDING_REQUESTS, MAX_REQUESTS = 16, 1024
MAX_SAFE_INTEGER = 9007199254740991


class FrameworkError(Exception):
    def __init__(self, code, message, phase='prepare'):
        super().__init__(message)
        self.code, self.phase, self.message = code, phase, message


def fail(code, message, phase='protocol'):
    raise FrameworkError(code, message, phase)


def public_error(error):
    if isinstance(error, FrameworkError):
        return {'code': error.code, 'phase': error.phase, 'message': error.message[:256] or 'Operation failed'}
    return {'code': 'workerCrashed', 'phase': 'invoke', 'message': 'Module execution failed; diagnostics remain local.'}


def assert_json(value):
    ancestors, count = set(), 0

    def visit(item, depth):
        nonlocal count
        count += 1
        if count > 100000 or depth > 64:
            fail('inputInvalid', 'JSON structure exceeds budget')
        if type(item) is str:
            if any(0xD800 <= ord(char) <= 0xDFFF for char in item):
                fail('inputInvalid', 'JSON strings require complete Unicode')
            return
        if item is None or type(item) is bool:
            return
        if type(item) in (int, float):
            if (type(item) is float and not math.isfinite(item)) or (item == int(item) and abs(item) > MAX_SAFE_INTEGER):
                fail('inputInvalid', 'Non-finite or unsafe integer; use strings for long IDs')
            return
        if type(item) not in (list, dict) or id(item) in ancestors:
            fail('inputInvalid', 'Only acyclic JSON data is supported')
        ancestors.add(id(item))
        if type(item) is dict:
            if any(type(key) is not str or any(0xD800 <= ord(char) <= 0xDFFF for char in key) for key in item):
                fail('inputInvalid', 'JSON object keys must be strings')
            children = item.values()
        else:
            children = item
        for child in children:
            visit(child, depth + 1)
        ancestors.remove(id(item))
    visit(value, 0)


def parse_json(text):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                fail('inputInvalid', 'Duplicate JSON field')
            result[key] = value
        return result
    try:
        value = json.loads(text, object_pairs_hook=pairs, parse_constant=lambda _: fail('inputInvalid', 'Invalid JSON number'))
        assert_json(value)
        return value
    except FrameworkError:
        raise
    except (ValueError, OverflowError, RecursionError):
        fail('inputInvalid', 'Invalid JSON')


def encode_frame(value, max_bytes=MAX_FRAME_BYTES):
    assert_json(value)
    data = (json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n').encode('utf-8')
    if len(data) > max_bytes:
        fail('protocolViolation', 'Frame exceeds byte budget')
    return data


class FrameDecoder:
    def __init__(self, max_bytes=MAX_FRAME_BYTES):
        if type(max_bytes) is not int or not 2 <= max_bytes <= MAX_FRAME_BYTES:
            fail('inputInvalid', 'Invalid frame budget')
        self.max_bytes, self._pending, self._closed = max_bytes, b'', False

    @property
    def buffered_bytes(self):
        return len(self._pending)

    def push(self, chunk, receive):
        if self._closed:
            fail('protocolViolation', 'Decoder closed')
        try:
            start = 0
            while start < len(chunk):
                newline = chunk.find(b'\n', start)
                end = len(chunk) if newline < 0 else newline
                part = chunk[start:end]
                if len(self._pending) + len(part) + 1 > self.max_bytes:
                    fail('protocolViolation', 'Frame exceeds byte budget')
                if newline < 0:
                    self._pending += part
                    break
                line, self._pending = self._pending + part, b''
                receive(parse_json(line.decode('utf-8', errors='strict')))
                start = newline + 1
        except Exception as error:
            self._closed, self._pending = True, b''
            if isinstance(error, FrameworkError) and error.code == 'protocolMismatch':
                raise
            fail('protocolViolation', 'Invalid, oversized or out-of-order frame')

    def finish(self):
        if self._closed:
            fail('protocolViolation', 'Decoder closed')
        self._closed = True
        if self._pending:
            self._pending = b''
            fail('protocolViolation', 'Truncated frame')


def _equal(a, b):
    if type(a) in (int, float) and type(b) in (int, float):
        return a == b
    if type(a) is not type(b):
        return False
    if type(a) is dict:
        return a.keys() == b.keys() and all(_equal(a[k], b[k]) for k in a)
    if type(a) is list:
        return len(a) == len(b) and all(_equal(x, y) for x, y in zip(a, b))
    return a == b


class _WireContract:
    """Closed subset for the shipped wire contract, NOT a general module JSON Schema engine.

    New unsupported schema keywords fail at SDK load instead of weakening validation.
    """
    _keywords = {'$schema', '$id', '$defs', '$ref', 'type', 'const', 'enum', 'properties', 'required',
                 'additionalProperties', 'oneOf', 'items', 'uniqueItems', 'minItems', 'maxItems',
                 'minLength', 'maxLength', 'minimum', 'maximum', 'pattern'}

    def __init__(self):
        self.schema = parse_json((Path(__file__).resolve().parents[2] / 'contracts/message.schema.json').read_text(encoding='utf-8'))
        self._check(self.schema)

    def _ref(self, reference):
        if not reference.startswith('#/$defs/') or reference.count('/') != 2:
            raise ValueError('Wire contract only supports direct local definitions')
        return self.schema['$defs'][reference.split('/')[-1]]

    def _check(self, schema):
        if set(schema) - self._keywords:
            raise ValueError('Unsupported wire schema keyword')
        if '$ref' in schema:
            self._ref(schema['$ref'])
        for key in ('$defs', 'properties'):
            for child in schema.get(key, {}).values():
                self._check(child)
        for child in schema.get('oneOf', []):
            self._check(child)
        if 'items' in schema:
            self._check(schema['items'])
        if schema.get('additionalProperties') not in (None, False):
            raise ValueError('Unsupported wire schema additionalProperties')

    def matches(self, value, schema=None):
        schema = self.schema if schema is None else schema
        if '$ref' in schema and not self.matches(value, self._ref(schema['$ref'])):
            return False
        kind = schema.get('type')
        if kind:
            accepted = {'object': type(value) is dict, 'array': type(value) is list, 'string': type(value) is str,
                        'integer': type(value) in (int, float) and value == int(value)}
            if kind not in accepted or not accepted[kind]:
                return False
        if 'const' in schema and not _equal(value, schema['const']):
            return False
        if 'enum' in schema and not any(_equal(value, v) for v in schema['enum']):
            return False
        if type(value) is dict:
            if any(key not in value for key in schema.get('required', [])):
                return False
            properties = schema.get('properties', {})
            if schema.get('additionalProperties') is False and set(value) - set(properties):
                return False
            if any(not self.matches(value[key], child) for key, child in properties.items() if key in value):
                return False
        if type(value) is list:
            if len(value) < schema.get('minItems', 0) or len(value) > schema.get('maxItems', MAX_SAFE_INTEGER):
                return False
            if schema.get('uniqueItems') and any(_equal(v, other) for i, v in enumerate(value) for other in value[:i]):
                return False
            if 'items' in schema and any(not self.matches(v, schema['items']) for v in value):
                return False
        if type(value) is str:
            if len(value) < schema.get('minLength', 0) or len(value) > schema.get('maxLength', MAX_SAFE_INTEGER):
                return False
            if 'pattern' in schema and re.search(schema['pattern'], value) is None:
                return False
        if type(value) in (int, float):
            if value < schema.get('minimum', -math.inf) or value > schema.get('maximum', math.inf):
                return False
        if 'oneOf' in schema and sum(self.matches(value, child) for child in schema['oneOf']) != 1:
            return False
        return True


_CONTRACT = _WireContract()


def assert_artifact_path(value):
    if '\\' in value or ':' in value or value.startswith('/') or any(
            not part or part in ('.', '..') or re.search(r'[\x00-\x1f<>"|?*]', part) or part.endswith(('.', ' ')) or
            re.match(r'^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)', part, re.I) for part in value.split('/')):
        fail('protocolViolation', 'Artifact needs a safe staging-relative path')


class ProtocolSession:
    def __init__(self, role, correlation, pin, features=None):
        assert_json(correlation); assert_json(pin)
        features = FEATURES if features is None else features
        if role not in ('host', 'worker') or any(f not in FEATURES for f in features) or len(set(features)) != len(features):
            fail('inputInvalid', 'Invalid role or local capabilities')
        self.role, self._correlation, self._pin = role, deepcopy(correlation), deepcopy(pin)
        self._sent, self._received, self.state = 0, 0, 'new'
        self._supported, self._offered, self._required, self._features = set(features), set(), set(), set()
        self._services, self._revoked, self._seen, self._pending = {}, set(), set(), {}
        self._artifacts, self._effects = {}, {}
        self._validate({**correlation, 'protocol': PROTOCOL, 'sequence': 1, 'type': 'hello', 'payload': {**pin, 'features': []}})

    @property
    def pin(self):
        return deepcopy(self._pin)

    @property
    def snapshot(self):
        return {'state': self.state, 'sent': self._sent, 'received': self._received, 'features': sorted(self._features),
                'pendingRequests': len(self._pending), 'effects': deepcopy(list(self._effects.values()))}

    def _validate(self, value):
        try:
            assert_json(value)
        except FrameworkError:
            fail('protocolViolation', 'Message is not supported JSON')
        if type(value) is dict and 'protocol' in value and value['protocol'] != PROTOCOL:
            fail('protocolMismatch', 'Incompatible protocol', 'handshake')
        if not _CONTRACT.matches(value):
            fail('protocolViolation', 'Message does not match contract')

    def send(self, kind, payload):
        value = {**self._correlation, 'protocol': PROTOCOL, 'sequence': self._sent + 1, 'type': kind, 'payload': payload}
        self._validate(value); encode_frame(value)
        self._transition(deepcopy(value), self.role)
        self._sent += 1
        return deepcopy(value)

    def receive(self, value):
        self._validate(value)  # FrameDecoder enforces incoming wire bytes before decoding.
        if value['sequence'] != self._received + 1 or any(value[k] != v for k, v in self._correlation.items()):
            fail('protocolViolation', 'Wrong correlation or sequence')
        self._transition(deepcopy(value), 'worker' if self.role == 'host' else 'host')
        self._received += 1
        return deepcopy(value)

    def _feature(self, feature):
        if feature not in self._features:
            fail('protocolViolation', 'Capability not negotiated')

    def _request(self, request_id):
        if request_id in self._seen or len(self._seen) >= MAX_REQUESTS or len(self._pending) >= MAX_PENDING_REQUESTS:
            fail('protocolViolation', 'Duplicate request or request budget exceeded')

    def _reply(self, request_id, kind):
        request = self._pending.get(request_id)
        if not request or request[0] != kind:
            fail('protocolViolation', 'Unmatched response')
        return request[1]

    def _transition(self, message, sender):
        kind, p = message['type'], message['payload']
        if self.state == 'terminal':
            fail('protocolViolation', 'Terminal channel')
        if kind == 'error':
            self.state = 'terminal'; return
        if kind == 'hello' and sender == 'worker' and self.state == 'new':
            actual = {k: v for k, v in p.items() if k not in ('features', 'requiredFeatures')}
            actual['operations'] = sorted(actual['operations'])
            expected = {**self._pin, 'operations': sorted(self._pin['operations'])}
            if not _equal(actual, expected):
                fail('protocolMismatch', 'Module/package/runtime pin mismatch', 'handshake')
            offered, required = set(p['features']), set(p.get('requiredFeatures', []))
            if not required <= offered or not required <= self._supported:
                fail('protocolMismatch', 'Required capability unavailable', 'handshake')
            self._offered, self._required, self.state = offered, required, 'hello'; return
        if kind == 'ready' and sender == 'host' and self.state == 'hello':
            features = set(p['features'])
            if not features <= self._offered or not features <= self._supported or not self._required <= features:
                fail('protocolMismatch', 'Capability negotiation mismatch', 'handshake')
            self._features, self.state = features, 'ready'; return
        if kind == 'invoke' and sender == 'host' and self.state == 'ready':
            if p['operation'] not in self._pin['operations']:
                fail('protocolViolation', 'Undeclared operation')
            grants = p.get('services', [])
            if grants:
                self._feature('services/1')
            if any(g['effect'] == 'externalWrite' for g in grants):
                self._feature('effects/1')
            if len({g['serviceHandle'] for g in grants}) != len(grants):
                fail('protocolViolation', 'Duplicate service handle')
            self._services, self.state = {g['serviceHandle']: g for g in grants}, 'running'; return
        active = self.state in ('running', 'cancelling')
        if kind == 'progress' and sender == 'worker' and active:
            if p['completed'] > p['total']:
                fail('protocolViolation', 'Invalid progress')
            return
        if kind == 'cancel' and sender == 'host' and self.state == 'running':
            self.state = 'cancelling'; return
        if kind == 'cancelled' and sender == 'worker' and self.state == 'cancelling':
            self.state = 'terminal'; return
        if kind == 'service.request' and sender == 'worker' and self.state == 'running':
            self._feature('services/1'); request_id = p['requestId']; self._request(request_id)
            grant = self._services.get(p['serviceHandle'])
            if not grant or p['serviceHandle'] in self._revoked:
                fail('protocolViolation', 'Unknown or revoked service handle')
            write, effect_id = grant['effect'] == 'externalWrite', p.get('effectId')
            if write != (effect_id is not None) or effect_id in self._effects:
                fail('protocolViolation', 'Missing, duplicate or unexpected effect ID')
            if effect_id:
                self._effects[effect_id] = {'effectId': effect_id, 'outcome': 'unknown', 'verification': 'not_run'}
            self._seen.add(request_id); self._pending[request_id] = ('service', p); return
        if kind == 'service.response' and sender == 'host' and active:
            request_id = p['requestId']; request = self._reply(request_id, 'service')
            effect_id, receipt = request.get('effectId'), p.get('receipt')
            if (effect_id is not None) != (receipt is not None) or (receipt and (receipt['effectId'] != effect_id or
                    (receipt['outcome'] in ('unknown', 'not_sent') and receipt['verification'] not in ('not_run', 'inconclusive')))):
                fail('protocolViolation', 'Effect receipt mismatch')
            if receipt:
                self._effects[effect_id] = receipt
            del self._pending[request_id]; return
        if kind == 'service.revoked' and sender == 'host' and active:
            handle = p['serviceHandle']
            if handle not in self._services or handle in self._revoked:
                fail('protocolViolation', 'Unknown or already revoked service')
            self._revoked.add(handle); return
        if kind == 'artifact.propose' and sender == 'worker' and self.state == 'running':
            self._feature('artifacts/1'); request_id = p['requestId']
            self._request(request_id); assert_artifact_path(p['path'])
            self._seen.add(request_id); self._pending[request_id] = ('artifact', p); return
        if kind in ('artifact.committed', 'artifact.rejected') and sender == 'host' and active:
            request_id = p['requestId']; request = self._reply(request_id, 'artifact')
            if kind == 'artifact.committed':
                artifact = p['artifact']
                if any(request[k] != artifact[k] for k in ('sha256', 'bytes', 'mediaType')) or artifact['artifactId'] in self._artifacts:
                    fail('protocolViolation', 'Artifact metadata mismatch or duplicate reference')
                self._artifacts[artifact['artifactId']] = artifact
            del self._pending[request_id]; return
        if kind == 'result' and sender == 'worker' and active:
            artifacts = p.get('artifacts', [])
            if self._pending or len({a['artifactId'] for a in artifacts}) != len(artifacts) or any(
                    not _equal(self._artifacts.get(a['artifactId']), a) for a in artifacts):
                fail('protocolViolation', 'Pending requests or uncommitted artifacts')
            self.state = 'terminal'; return
        fail('protocolViolation', 'Invalid message direction or state')


class Channel:
    """Blocking bounded binary transport; caller owns streams and execution deadlines."""
    def __init__(self, session, reader, writer):
        self.session, self.reader, self.writer, self.closed = session, reader, writer, False
        self._decoder = FrameDecoder()

    def receive(self):
        if self.closed:
            fail('protocolViolation', 'Channel closed')
        try:
            line = self.reader.readline(MAX_FRAME_BYTES + 1)
            if not line:
                self._decoder.finish(); self.closed = True
                if self.session.state != 'terminal':
                    fail('protocolViolation', 'EOF before terminal response')
                return None
            messages = []
            self._decoder.push(line, lambda value: messages.append(self.session.receive(value)))
            if not line.endswith(b'\n'):
                self._decoder.finish()
            if len(messages) != 1:
                fail('protocolViolation', 'Expected one complete frame')
            return messages[0]
        except Exception as error:
            self.closed = True
            if isinstance(error, FrameworkError):
                raise
            fail('protocolViolation', 'Protocol stream read failed')

    def send(self, kind, payload):
        if self.closed:
            fail('protocolViolation', 'Channel closed')
        data = encode_frame(self.session.send(kind, payload))
        try:
            offset = 0
            while offset < len(data):
                written = self.writer.write(data[offset:])
                if type(written) is not int or written <= 0 or written > len(data) - offset:
                    fail('protocolViolation', 'Protocol stream write failed')
                offset += written
            self.writer.flush()
        except Exception:
            self.closed = True
            fail('protocolViolation', 'Protocol stream write failed; no replay')

    def close(self):
        self.closed = True


class Cancelled(Exception):
    """Local cooperative cancellation, not an external effect rollback."""


class WorkerClient:
    """Sequential service/artifact proxy. Cancellation is observed at protocol receive points."""
    def __init__(self, session, reader, writer):
        if session.role != 'worker':
            fail('inputInvalid', 'Worker client requires a worker session')
        self.channel, self.session = Channel(session, reader, writer), session
        self.cancellation_requested, self._next = False, 0

    def _receive(self):
        message = self.channel.receive()
        if message is None:
            fail('protocolViolation', 'Unexpected terminal EOF')
        if message['type'] == 'cancel':
            self.cancellation_requested = True
            raise Cancelled()
        if message['type'] == 'error':
            error = message['payload']['error']
            raise FrameworkError(error['code'], error['message'], error['phase'])
        return message

    def start(self, features=None, required_features=None):
        self.channel.send('hello', {**self.session.pin, 'features': FEATURES if features is None else features,
                                    'requiredFeatures': [] if required_features is None else required_features})
        if self._receive()['type'] != 'ready':
            fail('protocolViolation', 'Expected ready')
        message = self._receive()
        if message['type'] != 'invoke':
            fail('protocolViolation', 'Expected invoke')
        return message['payload']

    def _request(self, kind, payload):
        if self.cancellation_requested:
            raise Cancelled()
        self._next += 1
        request_id = 'sdk-' + str(self._next)
        self.channel.send(kind, {**payload, 'requestId': request_id})
        while True:
            message = self._receive()
            if message['type'] == 'service.revoked':
                continue
            response = message['payload']
            if response.get('requestId') != request_id:
                fail('protocolViolation', 'Unexpected SDK response')
            if 'error' in response:
                error = response['error']
                raise FrameworkError(error['code'], error['message'], error['phase'])
            return response

    def service(self, handle, value, effect_id=None):
        payload = {'serviceHandle': handle, 'input': value}
        if effect_id is not None:
            payload['effectId'] = effect_id
        return self._request('service.request', payload)

    def artifact(self, metadata):
        return self._request('artifact.propose', metadata)['artifact']

    def result(self, output, artifacts=None):
        self.channel.send('result', {'output': output, 'artifacts': [] if artifacts is None else artifacts})

    def progress(self, completed, total):
        self.channel.send('progress', {'completed': completed, 'total': total})

    def cancelled(self, reason='cancelled'):
        self.channel.send('cancelled', {'reason': reason})

    def error(self, error):
        self.channel.send('error', {'error': public_error(error)})

    def close(self):
        self.channel.close()
