"""Nekko Agent's OpenAI-compatible server around AirLLM.

AirLLM is a library with no server, so the model server starts this script in
AirLLM's own Python (see airllm.rs). It loads one model, then answers
/health, /v1/models and /v1/chat/completions on 127.0.0.1. One reply is
generated at a time: every token streams the whole model from disk.
"""

import argparse
import json
import os
import re
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOOL_CALL = re.compile(r"<tool_call>\s*(\{.*?\})\s*</tool_call>", re.S)


def log(message):
    print(message, file=sys.stderr, flush=True)


def text_of(content):
    """OpenAI content (a string or a list of parts) as plain text; images are dropped."""
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    return "".join(p.get("text", "") for p in content if isinstance(p, dict) and p.get("type") == "text")


def template_messages(messages):
    """Messages as chat templates expect them: text content, tool-call arguments as objects."""
    out = []
    for m in messages:
        m = dict(m)
        m["content"] = text_of(m.get("content"))
        calls = []
        for c in m.get("tool_calls") or []:
            fn = dict(c.get("function") or {})
            if isinstance(fn.get("arguments"), str):
                try:
                    fn["arguments"] = json.loads(fn["arguments"] or "{}")
                except ValueError:
                    pass
            calls.append({**c, "function": fn})
        if calls:
            m["tool_calls"] = calls
        out.append(m)
    return out


def split_tool_calls(text):
    """Hermes-style <tool_call>{...}</tool_call> blocks as OpenAI tool calls, and the text left."""
    calls = []
    for raw in TOOL_CALL.findall(text):
        try:
            call = json.loads(raw)
        except ValueError:
            continue
        if not isinstance(call, dict) or "name" not in call:
            continue
        args = call.get("arguments", call.get("parameters", {}))
        calls.append({
            "id": "call_" + uuid.uuid4().hex[:24],
            "type": "function",
            "function": {"name": call["name"], "arguments": args if isinstance(args, str) else json.dumps(args)},
        })
    return (TOOL_CALL.sub("", text).strip() if calls else text), calls


class Model:
    def __init__(self, args):
        from airllm import AutoModel

        self.mac = sys.platform == "darwin"
        self.context = args.context
        kwargs = {"layer_shards_saving_path": args.layers, "max_seq_len": args.context}
        if args.compression != "none" and not self.mac:
            kwargs["compression"] = args.compression
        if not self.mac:
            import torch

            self.device = "cuda:0" if torch.cuda.is_available() else "cpu"
            kwargs["device"] = self.device
            log(f"AirLLM runs on {'the NVIDIA GPU' if self.device != 'cpu' else 'the CPU (no NVIDIA GPU found)'}.")
        log("Preparing layers (the first load of a model splits it once; later loads reuse the split)...")
        self.model = AutoModel.from_pretrained(args.model, **kwargs)
        self.tokenizer = self.model.tokenizer
        self.lock = threading.Lock()

    def prompt(self, body):
        kwargs = dict(body.get("chat_template_kwargs") or {})
        if body.get("tools"):
            kwargs["tools"] = body["tools"]
        return self.tokenizer.apply_chat_template(
            template_messages(body.get("messages") or []), add_generation_prompt=True, tokenize=False, **kwargs
        )

    def generate(self, body, on_text=None):
        """The reply text and token counts; `on_text` gets pieces as they are made (not on a Mac)."""
        prompt = self.prompt(body)
        asked = int(body.get("max_completion_tokens") or body.get("max_tokens") or 0)

        def room(prompt_tokens):
            # No limit asked for: whatever the context has left after the prompt
            # (it used to be 1024, which cut ordinary replies short).
            left = max(1, self.context - int(prompt_tokens))
            return min(asked, left) if asked > 0 else left

        with self.lock:
            if self.mac:
                import mlx.core as mx

                ids = self.tokenizer(prompt, return_tensors="np", add_special_tokens=False, truncation=True,
                                     max_length=self.context)["input_ids"]
                out = self.model.generate(mx.array(ids), max_new_tokens=room(ids.shape[1]), use_cache=True,
                                          return_dict_in_generate=True)
                text = out if isinstance(out, str) else self.tokenizer.decode(out[0], skip_special_tokens=True)
                return text, int(ids.shape[1]), len(self.tokenizer(text, add_special_tokens=False)["input_ids"])
            ids = self.tokenizer(prompt, return_tensors="pt", add_special_tokens=False, truncation=True,
                                 max_length=self.context)["input_ids"].to(self.device)
            kwargs = {"max_new_tokens": room(ids.shape[1]), "use_cache": True, "return_dict_in_generate": True}
            if on_text:
                from transformers import TextIteratorStreamer

                streamer = TextIteratorStreamer(self.tokenizer, skip_prompt=True, skip_special_tokens=True)
                result = {}
                worker = threading.Thread(target=lambda: result.update(out=self.model.generate(ids, streamer=streamer, **kwargs)))
                worker.start()
                pieces = []
                for piece in streamer:
                    pieces.append(piece)
                    on_text(piece)
                worker.join()
                text = "".join(pieces)
                made = result["out"].sequences.shape[1] - ids.shape[1] if "out" in result else len(pieces)
                return text, int(ids.shape[1]), int(made)
            out = self.model.generate(ids, **kwargs)
            new = out.sequences[0][ids.shape[1]:]
            return self.tokenizer.decode(new, skip_special_tokens=True), int(ids.shape[1]), int(len(new))


def handler_for(model, name):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass

        def send_json(self, status, value):
            data = json.dumps(value).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            path = self.path.split("?")[0]
            if path == "/health":
                return self.send_json(200, {"status": "ok"})
            if path in ("/v1/models", "/models"):
                return self.send_json(200, {"object": "list", "data": [{"id": name, "object": "model", "owned_by": "airllm"}]})
            self.send_json(404, {"error": {"message": f"{path} is not served here"}})

        def do_POST(self):
            path = self.path.split("?")[0]
            if path not in ("/v1/chat/completions", "/chat/completions"):
                return self.send_json(404, {"error": {"message": f"{path} is not served here"}})
            try:
                body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            except ValueError:
                return self.send_json(400, {"error": {"message": "The request body is not JSON."}})
            created, rid = int(time.time()), "chatcmpl-" + uuid.uuid4().hex[:24]
            base = {"id": rid, "created": created, "model": name}
            # Tool calls are only known once the reply is whole, so a reply with tools is not streamed piece by piece.
            live = body.get("stream") and not body.get("tools") and not model.mac
            try:
                if body.get("stream"):
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Cache-Control", "no-cache")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    self.close_connection = True

                    def chunk(delta, finish=None, usage=None):
                        event = {**base, "object": "chat.completion.chunk",
                                 "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
                        if usage:
                            event["usage"] = usage
                        self.wfile.write(f"data: {json.dumps(event)}\n\n".encode())
                        self.wfile.flush()

                    chunk({"role": "assistant"})
                    text, prompt_tokens, made = model.generate(body, (lambda t: chunk({"content": t})) if live else None)
                    content, calls = split_tool_calls(text)
                    if not live and content:
                        chunk({"content": content})
                    if calls:
                        chunk({"tool_calls": [{**c, "index": i} for i, c in enumerate(calls)]})
                    usage = {"prompt_tokens": prompt_tokens, "completion_tokens": made, "total_tokens": prompt_tokens + made}
                    chunk({}, "tool_calls" if calls else "stop", usage)
                    self.wfile.write(b"data: [DONE]\n\n")
                    self.wfile.flush()
                    return
                text, prompt_tokens, made = model.generate(body)
                content, calls = split_tool_calls(text)
                message = {"role": "assistant", "content": content or None}
                if calls:
                    message["tool_calls"] = calls
                self.send_json(200, {**base, "object": "chat.completion",
                                     "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls" if calls else "stop"}],
                                     "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": made,
                                               "total_tokens": prompt_tokens + made}})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as e:  # noqa: BLE001 - the client gets the reason, the log the trace
                log(f"Generation failed: {e!r}")
                if not body.get("stream"):
                    self.send_json(500, {"error": {"message": f"AirLLM could not answer: {e}"}})

    return Handler


def self_test():
    assert text_of([{"type": "text", "text": "a"}, {"type": "image_url"}, {"type": "text", "text": "b"}]) == "ab"
    msgs = template_messages([{"role": "assistant", "content": None,
                               "tool_calls": [{"id": "1", "type": "function", "function": {"name": "f", "arguments": "{\"x\": 1}"}}]}])
    assert msgs[0]["content"] == "" and msgs[0]["tool_calls"][0]["function"]["arguments"] == {"x": 1}
    text, calls = split_tool_calls('Sure.\n<tool_call>\n{"name": "read", "arguments": {"path": "a"}}\n</tool_call>')
    assert text == "Sure." and calls[0]["function"] == {"name": "read", "arguments": "{\"path\": \"a\"}"}
    assert split_tool_calls("<tool_call>not json</tool_call>") == ("<tool_call>not json</tool_call>", [])
    print("ok")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--model")
    p.add_argument("--name", default="default_model")
    p.add_argument("--host", default="127.0.0.1")
    p.add_argument("--port", type=int, default=8080)
    p.add_argument("--layers", help="Where the split layers are kept (a folder Nekko Agent owns)")
    p.add_argument("--compression", choices=["none", "8bit", "4bit"], default="none")
    p.add_argument("--context", type=int, default=4096)
    args = p.parse_args()
    if args.self_test:
        return self_test()
    os.makedirs(args.layers, exist_ok=True)
    model = Model(args)
    # Read by the model server: this model's split for this compression is done.
    open(os.path.join(args.layers, f"{args.compression}.ready"), "w").close()
    server = ThreadingHTTPServer((args.host, args.port), handler_for(model, args.name))
    log(f"AirLLM is serving {args.name} on http://{args.host}:{args.port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
