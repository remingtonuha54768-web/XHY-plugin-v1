"""Local conversion only. The host owns execution, artifact commits and recovery."""
from pathlib import Path
import hashlib
import json
import os
from conversion import convert as convert_records


def convert(value, config, context):
    if len(json.dumps(value, ensure_ascii=False).encode('utf-8')) > 512 * 1024:
        raise ValueError('Conversion input exceeds 512 KiB')
    if value['partial'] and not value['acceptPartial']:
        raise ValueError('Partial crawl requires explicit acceptance')
    identity = {key: value['identity'][key] for key in ('branchId', 'adminId') if key in value['identity']}
    data, bodies = convert_records(value['records'], value['shId'], value['categoryIds'],
                                  identity, value['publication'], value['partial'])
    # Validate everything before committing the first artifact. Preserve the
    # legacy serializer, whitespace, ordering, dates, IDs and HTML bytes.
    payloads = [(name, content.encode('utf-8'), 'text/html') for name, content in bodies.items()]
    # Legacy Path.write_text uses platform newlines for JSON; HTML explicitly
    # disables translation. Keep that distinction, including on Windows.
    manifest = (json.dumps(data, ensure_ascii=False, indent=2) + '\n').replace('\n', os.linesep)
    payloads.append(('articles.json', manifest.encode('utf-8'), 'application/json'))
    if len(payloads) > 16 or any(len(body) > 1024 * 1024 for _, body, _ in payloads) or sum(len(body) for _, body, _ in payloads) > 8 * 1024 * 1024:
        raise ValueError('Conversion exceeds artifact budget')
    context.progress(0, len(payloads))
    files = []
    for index, (name, body, media_type) in enumerate(payloads, 1):
        temporary = Path('converted-' + str(index))
        with temporary.open('xb') as stream:
            stream.write(body)
        ref = context.artifact({'path': temporary.name, 'sha256': hashlib.sha256(body).hexdigest(), 'bytes': len(body), 'mediaType': media_type})
        files.append({'path': name, 'artifact': ref})
        context.progress(index, len(payloads))
    return {'schemaVersion': 1, 'count': len(bodies), 'files': files}
