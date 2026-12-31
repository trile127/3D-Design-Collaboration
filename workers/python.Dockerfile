FROM python:3.12-slim-bookworm AS runtime
WORKDIR /opt/runner
RUN pip install --no-cache-dir wasmtime==51.0.0
RUN python - <<'PY'
import base64, hashlib, io, pathlib, tarfile, urllib.request
url = "https://registry.npmjs.org/@antonz/python-wasi/-/python-wasi-3.12.0.tgz"
data = urllib.request.urlopen(url, timeout=90).read()
digest = base64.b64encode(hashlib.sha512(data).digest()).decode()
if digest != "HPAJPGMGRU2eBcXbOfyCnqiTUBrXNGJv0hkXaFXk6TQSRYEP2OVrdHE/JKbR2aTXe+A7uI1n42gVFOVHLGJolw==":
    raise ValueError("Python package checksum failed")
with tarfile.open(fileobj=io.BytesIO(data)) as tar:
    for member in ["dist/python.wasm", "LICENSE", "README.md"]:
        pathlib.Path(member.split("/")[-1]).write_bytes(tar.extractfile("package/" + member).read())
PY
COPY python_worker.py .
USER 65532:65532
CMD ["python", "-I", "-B", "python_worker.py"]