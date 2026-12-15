"""API 키 저장소: macOS 키체인 전용 (keyring 라이브러리의 macOS Keychain 백엔드).

키를 파일·환경변수·로그에 남기지 않는다. 다른 백엔드(평문 파일 등)가 잡히면 저장을 거부한다.
"""
import keyring

SERVICE = "UpbitScannerLink"
_ALLOWED_BACKENDS = ("macOS", "Keychain")


def _check_backend():
    name = type(keyring.get_keyring()).__module__ + "." + type(keyring.get_keyring()).__name__
    if not any(k.lower() in name.lower() for k in _ALLOWED_BACKENDS):
        raise RuntimeError(f"macOS 키체인을 사용할 수 없습니다 (현재 저장소: {name}). 안전하지 않은 저장소에는 키를 저장하지 않습니다.")


def save_keys(access_key: str, secret_key: str):
    _check_backend()
    keyring.set_password(SERVICE, "access_key", access_key.strip())
    keyring.set_password(SERVICE, "secret_key", secret_key.strip())


def load_keys():
    _check_backend()
    a = keyring.get_password(SERVICE, "access_key")
    s = keyring.get_password(SERVICE, "secret_key")
    if not a or not s:
        return None
    return a, s


def delete_keys():
    for k in ("access_key", "secret_key"):
        try:
            keyring.delete_password(SERVICE, k)
        except keyring.errors.PasswordDeleteError:
            pass


def masked(access_key: str) -> str:
    return access_key[:4] + "…" + access_key[-2:] if access_key and len(access_key) > 8 else "****"
