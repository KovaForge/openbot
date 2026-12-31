const READ_GAP_MS = 250;

interface Waiter {
  resolve: () => void;
  reject: (error: unknown) => void;
}

export function spaced(read: () => Promise<boolean>): () => Promise<void> {
  let waiting: Waiter[] = [];
  let running = false;
  let readAt = 0;

  async function pump(): Promise<void> {
    running = true;
    while (waiting.length) {
      const wait = readAt + READ_GAP_MS - Date.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      const batch = waiting;
      waiting = [];
      readAt = Date.now();
      try {
        if (await read()) for (const waiter of batch) waiter.resolve();
        else waiting.push(...batch);
      } catch (error) {
        for (const waiter of batch) waiter.reject(error);
      }
    }
    running = false;
  }

  return () =>
    new Promise<void>((resolve, reject) => {
      waiting.push({ resolve, reject });
      if (!running) void pump();
    });
}
