"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

type Listing = {
  appId: string;
  name: string;
  subtitle: string | null;
  developer: string;
  icon: string | null;
  category: string | null;
  genres: string[];
  country: string;
  averageRating: number | null;
  ratingCount: number | null;
  screenshotCount: number;
  ipadScreenshotCount: number;
  version: string | null;
  currentVersionReleaseDate: string | null;
};

type ChatState = {
  stage: "idle" | "awaiting-confirmation" | "running-audit";
  pendingListing: Listing | null;
};

const AFFIRMATIVE_RE = /^(yes|yep|yeah|y|confirm|correct|that one|looks right)\b/i;

export default function Home() {
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      content:
        "Paste an Apple App Store URL and I'll run an ASO audit. I'll confirm the app first before the full analysis.",
    },
  ]);
  const [state, setState] = useState<ChatState>({
    stage: "idle",
    pendingListing: null,
  });
  const [loading, setLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  const statusText = useMemo(() => {
    if (statusMessage) return statusMessage;
    if (loading && state.stage === "awaiting-confirmation") return "Fetching listing...";
    if (loading && state.stage === "running-audit") return "Running ASO audit...";
    if (state.stage === "awaiting-confirmation") return "Waiting for your confirmation";
    return "Ready";
  }, [loading, state.stage, statusMessage]);

  async function sendMessage(content: string) {
    const nextMessages = [...messages, { role: "user" as const, content }];
    setMessages(nextMessages);
    setLoading(true);
    setStatusMessage(null);

    const optimisticStage =
      state.stage === "awaiting-confirmation" ? "running-audit" : state.stage;
    setState((prev) => ({ ...prev, stage: optimisticStage }));

    const abortController = new AbortController();
    const timeoutId = setTimeout(() => abortController.abort(), 250_000);

    try {
      const shouldStream =
        state.stage === "awaiting-confirmation" &&
        AFFIRMATIVE_RE.test(content.trim());

      if (shouldStream) {
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: "" },
        ]);
        setStreaming(true);
      }

      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: nextMessages, state, stream: shouldStream }),
        signal: abortController.signal,
      });

      const contentType = response.headers.get("content-type") ?? "";

      if (shouldStream && contentType.includes("application/x-ndjson")) {
        const reader = response.body?.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let streamedContent = "";
        let receivedDone = false;

        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.trim()) continue;

            const event = JSON.parse(line) as
              | { type: "status"; message: string }
              | { type: "delta"; chunk: string }
              | { type: "done"; state?: ChatState }
              | { type: "error"; message: string };

            if (event.type === "status") {
              setStatusMessage(event.message);
            }

            if (event.type === "delta") {
              streamedContent += event.chunk;
              setStatusMessage(null);
              setMessages((prev) => {
                const updated = [...prev];
                updated[updated.length - 1] = {
                  role: "assistant",
                  content: streamedContent,
                };
                return updated;
              });
            }

            if (event.type === "error") {
              setMessages((prev) => {
                const updated = [...prev];
                const last = updated[updated.length - 1];
                if (last?.role === "assistant") {
                  updated[updated.length - 1] = {
                    role: "assistant",
                    content: streamedContent
                      ? `${streamedContent}\n\n_${event.message}_`
                      : event.message,
                  };
                } else {
                  updated.push({ role: "assistant", content: event.message });
                }
                return updated;
              });
            }

            if (event.type === "done") {
              receivedDone = true;
              if (event.state) setState(event.state);
            }
          }
        }

        if (!receivedDone) {
          setState({ stage: "idle", pendingListing: null });
        }
      } else {
        const data = await response.json();
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: data.message ?? "No response." },
        ]);
        if (data.state) setState(data.state);
      }
    } catch (error) {
      const msg =
        error instanceof Error && error.name === "AbortError"
          ? "Request timed out. Please try again."
          : "Something went wrong while running the audit.";
      setMessages((prev) => [...prev, { role: "assistant", content: msg }]);
      setState({ stage: "idle", pendingListing: null });
    } finally {
      clearTimeout(timeoutId);
      setLoading(false);
      setStreaming(false);
      setStatusMessage(null);
      setState((prev) =>
        prev.stage === "running-audit" ? { stage: "idle", pendingListing: null } : prev,
      );
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col gap-4 px-4 py-6 md:px-8">
      <section className="rounded-lg border border-neutral-200 bg-white p-4">
        <h1 className="text-2xl font-semibold text-neutral-900">ASO Audit Agent</h1>
        <p className="mt-1 text-sm text-neutral-500">{statusText}</p>
      </section>

      <section className="flex-1 rounded-lg border border-neutral-200 bg-white p-4">
        <div className="flex max-h-[62vh] flex-col gap-3 overflow-y-auto pr-1">
          {messages.map((message, index) => (
            <article
              key={`${message.role}-${index}`}
              className={
                message.role === "user"
                  ? "self-end rounded-lg bg-neutral-900 px-4 py-3 text-sm text-white"
                  : "self-start w-full rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-900"
              }
            >
              {message.role === "assistant" ? (
                <div className="prose prose-sm max-w-none">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      img: (props) => (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          {...props}
                          alt={props.alt ?? ""}
                          className="h-16 w-16 rounded-xl object-cover"
                        />
                      ),
                      table: ({ children }) => (
                        <div className="my-3 overflow-x-auto rounded-lg border border-neutral-200">
                          <table className="w-full border-collapse text-xs">
                            {children}
                          </table>
                        </div>
                      ),
                      thead: ({ children }) => (
                        <thead className="bg-neutral-100 text-neutral-600">
                          {children}
                        </thead>
                      ),
                      tbody: ({ children }) => (
                        <tbody className="divide-y divide-neutral-100">
                          {children}
                        </tbody>
                      ),
                      tr: ({ children }) => (
                        <tr className="hover:bg-neutral-50">{children}</tr>
                      ),
                      th: ({ children }) => (
                        <th className="px-3 py-2 text-left font-semibold">
                          {children}
                        </th>
                      ),
                      td: ({ children }) => (
                        <td className="px-3 py-2 align-top text-neutral-700">
                          {children}
                        </td>
                      ),
                    }}
                  >
                    {message.content}
                  </ReactMarkdown>
                </div>
              ) : (
                message.content
              )}
            </article>
          ))}
          {loading && !streaming ? (
            <div className="self-start rounded-lg border border-neutral-200 bg-neutral-50 px-4 py-3 text-sm text-neutral-400">
              Working...
            </div>
          ) : null}
          <div ref={messagesEndRef} />
        </div>
      </section>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!input.trim() || loading) return;
          void sendMessage(input.trim());
          setInput("");
        }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            state.stage === "awaiting-confirmation"
              ? "Type yes to confirm, or paste a different URL..."
              : "Paste an App Store URL..."
          }
          className="w-full rounded-lg border border-neutral-300 px-3 py-3 text-sm outline-none focus:border-neutral-500"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="rounded-lg bg-neutral-900 px-4 py-3 text-sm font-medium text-white disabled:opacity-40"
        >
          Send
        </button>
      </form>
    </main>
  );
}
