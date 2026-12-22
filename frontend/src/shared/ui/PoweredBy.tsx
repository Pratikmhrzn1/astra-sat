/** Small credit line for Astra Cloud, shown at the foot of every page. Only the text and logo are the link. */
export function PoweredBy() {
  return (
    <div className="mt-10 mb-6 flex justify-center">
      <a
        href="https://astracloud.com.np"
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-2 text-xs text-subtle no-underline hover:text-ink"
      >
        Powered by
        <img src="/astracloud-logo.png" alt="Astra Cloud" width={88} height={20} className="astra-logo h-5 w-auto" />
      </a>
    </div>
  );
}
