import { useCallback, useEffect, useRef, useState } from "react";
import { saveArchiveDraft } from "@/server/archive/actions";
import { actionErrorMessage } from "@/lib/action-error";
import type { ArchiveDraftInput } from "@/server/archive/schemas";

// 同一窗口的自动保存、退出和送审共用队列。跨窗口以数据库版本为准。
export function useArchiveDraft(matterId: string, payload: ArchiveDraftInput | null) {
  const body = payload ? JSON.stringify(payload) : null;
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const version = useRef(0);
  const saved = useRef<string | null>(null);
  const queue = useRef(Promise.resolve());
  const init = useCallback((revision: number, notice: string) => {
    version.current = revision;
    saved.current = null;
    setFailure("");
    setMessage(notice);
  }, []);
  const flush = useCallback(() => {
    const operation = queue.current.then(async () => {
      if (body && saved.current !== body) {
        setMessage("正在保存草稿…");
        try {
          version.current = await saveArchiveDraft({
            matterId,
            revision: version.current,
            payload: JSON.parse(body),
          });
          saved.current = body;
          setMessage("草稿已保存 · 第 " + version.current + " 版");
          setFailure("");
        } catch (error) {
          setFailure("保存失败 · " + actionErrorMessage(error));
          setMessage("");
          throw error;
        }
      }
      return version.current;
    });
    queue.current = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }, [body, matterId]);
  useEffect(() => {
    if (!body) return;
    if (saved.current === null) saved.current = body;
    if (body === saved.current) return;
    const timer = setTimeout(() => {
      void flush().catch(() => {});
    }, 700);
    const warn = (event: BeforeUnloadEvent) => {
      if (body !== saved.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("beforeunload", warn);
    };
  }, [body, flush]);
  return { message, failure, init, flush };
}
