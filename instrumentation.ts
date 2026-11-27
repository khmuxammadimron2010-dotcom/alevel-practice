// Next.js calls register() once when the server starts.
// We use it to run database migrations, create the admin, and (later) start the worker.
export async function register() {
  // Only in the Node.js server, not in the edge runtime or during `next build`.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startup } = await import("./lib/startup");
    try {
      await startup();
    } catch (err) {
      // Log loudly and exit so the problem is obvious in Railway's deploy logs
      // (and Railway restarts/flags the deploy) instead of serving a broken site.
      console.error("[startup] FAILED:", err);
      process.exit(1);
    }
  }
}
