/**
 * Shared frame for every signed-in page: one content width and padding.
 * Navigation lives in the root Header.
 */
export default function ProtectedAppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <div className="mx-auto w-full max-w-6xl px-4 pb-16 pt-8 sm:px-6 sm:pt-10">{children}</div>;
}
