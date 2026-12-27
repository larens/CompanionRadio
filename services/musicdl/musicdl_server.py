import json
import os
import queue
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from musicdl import musicdl as musicdl_package


DEFAULT_SOURCES = [
    "MiguMusicClient",
    "KuwoMusicClient",
]

_client = None
_client_created_at = 0.0
_client_lock = threading.Lock()
_client_ttl_seconds = max(
    60,
    int(os.environ.get("MUSICDL_CLIENT_TTL_SECONDS", "900")),
)
_search_timeout_seconds = max(
    5.0,
    float(os.environ.get("MUSICDL_SEARCH_TIMEOUT_SECONDS", "20")),
)


def _configured_sources():
    raw = os.environ.get("MUSICDL_SOURCES", "").strip()
    if not raw:
        return DEFAULT_SOURCES
    return [
        item.strip()
        for item in raw.split(",")
        if item.strip() and item.strip() in DEFAULT_SOURCES
    ] or DEFAULT_SOURCES


def _search_size():
    try:
        return max(1, min(20, int(os.environ.get("MUSICDL_SEARCH_SIZE", "10"))))
    except (TypeError, ValueError):
        return 10


def _companion_data_dir():
    env_dir = (
        os.environ.get("COMPANION_RADIO_DATA_DIR")
        or os.environ.get("CLAUDEFM_DATA_DIR")
        or ""
    ).strip()
    if env_dir and os.path.isabs(env_dir):
        return env_dir

    repo_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    for name in ("install-macos.json", "install-linux.json", "install-windows.json"):
        config_path = os.path.join(repo_root, "host", name)
        try:
            with open(config_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            data_dir = str(data.get("dataDir") or "").strip()
            if data_dir and os.path.isabs(data_dir):
                return data_dir
        except Exception:
            continue

    home = os.path.expanduser("~")
    if sys.platform == "darwin":
        preferred = os.path.join(home, "Documents", "CompanionRadio")
        legacy = os.path.join(home, "Documents", "Claudefm")
    elif os.name == "nt":
        app_data = os.environ.get("APPDATA") or os.path.join(home, "AppData", "Roaming")
        preferred = os.path.join(app_data, "CompanionRadio")
        legacy = os.path.join(app_data, "Claudefm")
    else:
        xdg_data = os.environ.get("XDG_DATA_HOME") or os.path.join(home, ".local", "share")
        preferred = os.path.join(xdg_data, "CompanionRadio")
        legacy = os.path.join(xdg_data, "Claudefm")
    if os.path.isdir(preferred) or not os.path.isdir(legacy):
        return preferred
    return legacy


def _client_for_sources(sources):
    global _client, _client_created_at
    requested = [source for source in sources if source in DEFAULT_SOURCES]
    if not requested:
        requested = DEFAULT_SOURCES
    with _client_lock:
        if _client is None or time.monotonic() - _client_created_at > _client_ttl_seconds:
            config = {
                source: {
                    "search_size_per_source": _search_size(),
                    "disable_print": True,
                }
                for source in requested
            }
            _client = musicdl_package.MusicClient(
                music_sources=requested,
                init_music_clients_cfg=config,
                clients_threadings={source: 1 for source in requested},
            )
            _client_created_at = time.monotonic()
        return _client


def _invalidate_client(client):
    global _client, _client_created_at
    with _client_lock:
        if _client is client:
            _client = None
            _client_created_at = 0.0


def _song_info_to_dict(item):
    if isinstance(item, dict):
        source = item
    elif hasattr(item, "__dict__"):
        source = vars(item)
    else:
        return {}
    download_url = source.get("download_url", "")
    if not isinstance(download_url, str):
        download_url = str(download_url or "")
    return {
        "song_name": source.get("song_name") or "",
        "singers": source.get("singers") or "",
        "album": source.get("album") or "",
        "source": source.get("source") or "",
        "root_source": source.get("root_source") or "",
        "identifier": source.get("identifier") or "",
        "duration_s": source.get("duration_s") or 0,
        "cover_url": source.get("cover_url") or "",
        "streamUrl": download_url,
        "ext": source.get("ext") or "",
        "file_size_bytes": source.get("file_size_bytes") or 0,
    }


def _songs_from_results(source_results):
    songs = []
    for item in source_results or []:
        song = _song_info_to_dict(item)
        if song.get("song_name") and song.get("singers") and song.get("streamUrl"):
            songs.append(song)
    return songs


def _normalize_match_text(value):
    return "".join(
        ch
        for ch in str(value or "").strip().lower()
        if ch.isalnum()
    )


def _has_confident_match(keyword, songs):
    normalized_keyword = _normalize_match_text(keyword)
    if not normalized_keyword:
        return False
    for song in songs:
        name = _normalize_match_text(song.get("song_name"))
        singers = _normalize_match_text(song.get("singers"))
        if len(name) < 2 or name not in normalized_keyword:
            continue
        if not singers or singers == name or singers not in normalized_keyword:
            continue
        return True
    return False


def _search_songs_once(client, sources, keyword):
    completions = queue.Queue()

    def run_source(source):
        results = []
        try:
            results = client.music_clients[source].search(
                keyword=keyword,
                num_threadings=1,
            )
        except Exception as error:
            print(f"[MusicDL] {source} search failed: {error}", flush=True)
        completions.put(results)

    for source in sources:
        threading.Thread(
            target=run_source,
            args=(source,),
            daemon=True,
        ).start()

    deadline = time.monotonic() + _search_timeout_seconds
    pending = len(sources)
    collected = []
    seen = set()
    while pending > 0:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        try:
            results = completions.get(timeout=remaining)
        except queue.Empty:
            break
        pending -= 1
        songs = _songs_from_results(results)
        for song in songs:
            key = (
                str(song.get("source") or ""),
                str(song.get("song_name") or ""),
                str(song.get("singers") or ""),
            )
            if key in seen:
                continue
            seen.add(key)
            collected.append(song)
        if _has_confident_match(keyword, collected):
            return collected
    return collected


def search_tracks(keyword):
    keyword = str(keyword or "").strip()
    if not keyword:
        return {"ok": False, "error": "missing keyword", "results": []}
    try:
        sources = _configured_sources()
        client = _client_for_sources(sources)
        started_at = time.monotonic()
        songs = _search_songs_once(client, sources, keyword)
        elapsed = time.monotonic() - started_at
        if not songs and elapsed < 2.0:
            _invalidate_client(client)
            songs = _search_songs_once(
                _client_for_sources(sources),
                sources,
                keyword,
            )
        return {"ok": True, "results": songs}
    except Exception as error:
        return {"ok": False, "error": str(error), "results": []}


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, payload, status=200):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Range")
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self._send_json({"ok": True, "service": "musicdl", "port": int(os.environ.get("MUSICDL_PORT", "3001"))})
            return
        if parsed.path == "/audio/proxy":
            self._proxy_audio(parsed)
            return
        if parsed.path.startswith("/cover/"):
            self._serve_cover(parsed.path[len("/cover/"):])
            return
        if parsed.path != "/search":
            self._send_json({"ok": False, "error": "not found"}, 404)
            return
        keyword = (parse_qs(parsed.query).get("keyword") or [""])[0]
        self._send_json(search_tracks(keyword))

    def _serve_cover(self, cover_id):
        cid = str(cover_id or "").strip().lower()
        if not cid or any(ch not in "0123456789abcdef" for ch in cid):
            self._send_json({"ok": False, "error": "invalid cover id"}, 400)
            return
        covers_dir = os.path.join(_companion_data_dir(), "cache", "covers")
        match = None
        try:
            for name in os.listdir(covers_dir):
                if name.startswith(cid):
                    match = name
                    break
        except OSError:
            pass
        if not match:
            self._send_json({"ok": False, "error": "cover not found"}, 404)
            return
        path = os.path.join(covers_dir, match)
        try:
            with open(path, "rb") as f:
                data = f.read()
        except OSError:
            self._send_json({"ok": False, "error": "cover read failed"}, 500)
            return
        ext = match.rsplit(".", 1)[-1].lower() if "." in match else ""
        content_type = {
            "png": "image/png",
            "webp": "image/webp",
            "gif": "image/gif",
            "jpg": "image/jpeg",
            "jpeg": "image/jpeg",
        }.get(ext, "")
        if not content_type:
            if data[:8] == b"\x89PNG\r\n\x1a\n":
                content_type = "image/png"
            elif data[:4] == b"RIFF" and data[8:12] == b"WEBP":
                content_type = "image/webp"
            elif data[:6] in (b"GIF87a", b"GIF89a"):
                content_type = "image/gif"
            else:
                content_type = "image/jpeg"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "public, max-age=86400")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(data)

    def _proxy_audio(self, parsed):
        target = (parse_qs(parsed.query).get("url") or [""])[0]
        if not target.startswith(("http://", "https://")):
            self._send_json({"ok": False, "error": "invalid audio url"}, 400)
            return
        request_headers = {"User-Agent": "CompanionRadioMusicDL/1.0"}
        range_header = self.headers.get("Range")
        if range_header:
            request_headers["Range"] = range_header
        try:
            request = urllib.request.Request(target, headers=request_headers)
            upstream = urllib.request.urlopen(request, timeout=30)
            status = upstream.status
            if status not in (200, 206):
                self._send_json({"ok": False, "error": "audio unavailable"}, status)
                return
            self.send_response(status)
            for name in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified"):
                value = upstream.headers.get(name)
                if value:
                    self.send_header(name, value)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            while True:
                chunk = upstream.read(128 * 1024)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except Exception as error:
            if not self.headers_sent:
                self._send_json({"ok": False, "error": str(error)}, 502)


if __name__ == "__main__":
    port = int(os.environ.get("MUSICDL_PORT", "3001"))
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"[MusicDL] listening on http://localhost:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.server_close()
