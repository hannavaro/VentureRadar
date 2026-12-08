import Link from "next/link";
import { Empty } from "@/components/ui";

export default function NotFound() {
  return <Empty title="Страница не найдена" message="Проверьте адрес или вернитесь к обзору рабочего пространства." action={<Link className="button primary" href="/">Вернуться к обзору</Link>} />;
}
