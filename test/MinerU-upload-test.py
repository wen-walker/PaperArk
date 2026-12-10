import os
import sys
from pathlib import Path

import requests

if len(sys.argv) != 2:
    raise SystemExit('Usage: python test/MinerU-upload-test.py <pdf-path>')

pdf_path = Path(sys.argv[1])
if not pdf_path.is_file():
    raise SystemExit(f'PDF not found: {pdf_path}')

token = os.environ['MINERU_API_TOKEN']
url = "https://mineru.net/api/v4/file-urls/batch"
header = {"Content-Type": "application/json", "Authorization": f"Bearer {token}"}
data = {"files": [{"name": pdf_path.name}], "model_version": "vlm"}
try:
    response = requests.post(url, headers=header, json=data)
    if response.status_code == 200:
        result = response.json()

        if result["code"] == 0:
            batch_id = result["data"]["batch_id"]
            urls = result["data"]["file_urls"]
            print(f"batch_id: {batch_id}")
            for upload_url in urls:
                with pdf_path.open("rb") as f:
                    res_upload = requests.put(upload_url, data=f)
                    if res_upload.status_code == 200:
                        print("Upload succeeded")
                    else:
                        print(f"Upload failed: HTTP {res_upload.status_code}")
        else:
            print("apply upload url failed,reason:{}".format(result["msg"]))
    else:
        print(
            "response not success. status:{} ,result:{}".format(
                response.status_code, response
            )
        )

except requests.RequestException as err:
    raise SystemExit(f'HTTP request failed: {type(err).__name__}')
