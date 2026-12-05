"use client";

export default function SubscribeError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-background text-cream">
      <h2 className="mb-2 text-xl font-semibold">Something went wrong</h2>
      <p className="mb-6 text-sm text-neutral-400">{error.message || "An unexpected error occurred."}</p>
      <button
        onClick={() => retry()}
        className="rounded-full bg-gold-cta px-4 py-2 text-sm font-medium text-gold-deep transition-opacity hover:opacity-80"
      >
        Try again
      </button>
    </div>
  );
}
