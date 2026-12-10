import os
import sys

import requests

if len(sys.argv) != 2:
    raise SystemExit('Usage: python test/MinerU-download-test.py <batch-id>')

token = os.environ['MINERU_API_TOKEN']
batch_id = sys.argv[1]
url = f"https://mineru.net/api/v4/extract-results/batch/{batch_id}"
header = {"Content-Type": "application/json", "Authorization": f"Bearer {token}"}

res = requests.get(url, headers=header)
print(res.status_code)
print(res.json())
print(res.json()["data"])
