"use client";

import { Empty } from "@/components/ui";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return <Empty title="Не удалось открыть раздел" message="Попробуйте загрузить страницу повторно." action={<button className="button primary" onClick={reset}>Повторить</button>} />;
}
