"""Module-local checks; no host, credentials, site packages or network."""
from pathlib import Path
import importlib.util
import unittest

spec = importlib.util.spec_from_file_location('conversion', Path(__file__).with_name('conversion.py'))
conversion = importlib.util.module_from_spec(spec)
spec.loader.exec_module(conversion)


class ConversionTests(unittest.TestCase):
    def test_identity_date_and_long_id(self):
        record = {'url': 'https://mp.weixin.qq.com/s?__biz=synthetic&mid=1&idx=1&sn=x', 'title': ' 标题 ', 'content': '<p>中文</p>', 'publishTime': '2026-11-01'}
        value, bodies = conversion.convert([record], '90071992547409931230', ['90071992547409931231'])
        self.assertEqual(value['target']['shId'], '90071992547409931230')
        self.assertEqual(value['articles'][0]['publishTime'], '2026-11-01 00:00:00')
        self.assertEqual(list(bodies.values()), ['<p>中文</p>'])
        with self.assertRaises(ValueError):
            conversion.convert([record, {**record, 'url': record['url'].replace('sn=x','sn=y')}], '1', ['2'])
        with self.assertRaises(ValueError):
            conversion.convert([{**record, 'publishTime': '2026-02-30'}], '1', ['2'])


if __name__ == '__main__':
    unittest.main()
