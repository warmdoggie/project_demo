import io
import threading
from importlib.metadata import version

from PIL import Image


class RembgEngine:
    def __init__(self, model_name: str):
        self.model_name = model_name
        self.model_version = version("rembg")
        self._session = None
        self._lock = threading.Lock()

    def is_ready(self) -> bool:
        return self._session is not None

    def load(self) -> None:
        self._get_session()

    def _get_session(self):
        if self._session is not None:
            return self._session
        with self._lock:
            if self._session is None:
                from rembg import new_session

                self._session = new_session(self.model_name)
        return self._session

    def alpha(self, source_bytes: bytes) -> Image.Image:
        from rembg import remove

        mask_bytes = remove(source_bytes, session=self._get_session(), only_mask=True)
        with Image.open(io.BytesIO(mask_bytes)) as mask:
            mask.load()
            return mask.convert("L")
