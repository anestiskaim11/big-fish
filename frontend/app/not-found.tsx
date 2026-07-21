import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-[50dvh] flex-col items-center justify-center gap-4 p-8">
      <p className="text-lg text-[--text-primary]">Page not found.</p>
      <Link href="/" className="text-[--accent-light] hover:underline">
        Back to Big Fish
      </Link>
    </div>
  );
}
