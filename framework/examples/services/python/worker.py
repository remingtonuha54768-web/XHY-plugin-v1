from pathlib import Path
import hashlib
import time


def read(value, config, context):
    context.progress(1, 3)
    time.sleep(config.get('delayMs', 0) / 1000)
    handles = {service['interface']: service['serviceHandle'] for service in context.services}
    principal = context.service(handles['synthetic.identity/v1'], {})['output']
    context.progress(2, 3)
    result = context.service(handles['synthetic.request/v1'], value)['output']
    if principal['tenantId'] != result['tenantId'] or principal['subjectId'] != result['subjectId']:
        raise ValueError('scope mismatch')
    content = ('\n'.join([result['tenantId'], result['subjectId'], result['key'], result['value'], ''])).encode('utf-8')
    with Path('read.txt').open('xb') as file:
        file.write(content)
    context.artifact({'path': 'read.txt', 'sha256': hashlib.sha256(content).hexdigest(), 'bytes': len(content), 'mediaType': 'text/plain'})
    context.progress(3, 3)
    return result
