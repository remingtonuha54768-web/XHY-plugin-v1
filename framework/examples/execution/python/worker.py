from pathlib import Path
import hashlib
import time


def run(value, config, context):
    context.progress(1, 2)
    if value['mode'] == 'effect':
        context.service('synthetic-write', {'text': value['text'], 'sourceId': value['sourceId']}, 'write-1')
    if value['mode'] == 'memory':
        # Bounded to 128 MiB even if the provider is defective. The Job is limited to 64 MiB.
        blocks = []
        for _ in range(16):
            blocks.append(bytearray(8 * 1024 * 1024))
        raise RuntimeError('Expected OS memory limit')
    if value['mode'] == 'wait':
        time.sleep(value.get('delayMs', 1000) / 1000)
    if value['mode'] == 'hang':
        while True:
            pass
    output = {'text': value['text'].upper(), 'sourceId': value['sourceId']}
    content = (output['text'] + '\n' + output['sourceId'] + '\n').encode('utf-8')
    with Path('output.txt').open('xb') as file:
        file.write(content)
    context.artifact({'path': 'output.txt', 'sha256': hashlib.sha256(content).hexdigest(), 'bytes': len(content), 'mediaType': 'text/plain'})
    context.progress(2, 2)
    return output
