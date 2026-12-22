`squirrelevant` is a local loopback HTTP proxy (`127.0.0.1:8792`) that sits between AI coding agents and OpenAI-compatible or Anthropic model providers. It prunes stale context — superseded duplicate file reads, aged bulky tool outputs, and marked context sections — only when flushing pays off against the provider's prompt cache (`cache-aware` mode).

Every removed span is persisted in the local recall store and replaced in the prompt with a short note carrying its recall ID, so nothing cut is ever lost.
