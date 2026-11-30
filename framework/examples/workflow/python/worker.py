from pathlib import Path
import hashlib
import time


def transform(value, config, context):
    context.progress(1, 2)
    time.sleep(config.get('delayMs', 0) / 1000)
    if config.get('fail', False):
        raise RuntimeError('synthetic-workflow-failure')
    result = {'text': config.get('prefix', '') + value['text'].upper(), 'sourceId': value['sourceId']}
    content = (result['text'] + '\n' + result['sourceId'] + '\n').encode('utf-8')
    with Path('output.txt').open('xb') as file:
        file.write(content)
    context.artifact({'path': 'output.txt', 'sha256': hashlib.sha256(content).hexdigest(), 'bytes': len(content), 'mediaType': 'text/plain'})
    context.progress(2, 2)
    return result
