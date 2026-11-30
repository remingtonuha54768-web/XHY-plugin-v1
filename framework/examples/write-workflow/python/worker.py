from pathlib import Path
import hashlib


def write(value, config, context):
    context.progress(1, 2)
    try:
        context.service('synthetic-write', value, 'write-1')
    except Exception:
        if not config.get('ignoreEffectError', False):
            raise
    result = {'text': value['text'].upper(), 'sourceId': value['sourceId']}
    content = (result['text'] + '\n' + result['sourceId'] + '\n').encode('utf-8')
    with Path('output.txt').open('xb') as file:
        file.write(content)
    context.artifact({'path': 'output.txt', 'sha256': hashlib.sha256(content).hexdigest(), 'bytes': len(content), 'mediaType': 'text/plain'})
    context.progress(2, 2)
    return result
