export interface PagefindResult {
  url: string;
  meta?: { title?: string };
  excerpt?: string;
  sub_results?: { title?: string; excerpt?: string }[];
}

export interface PagefindModule {
  options(config: { baseUrl: string }): Promise<void>;
  init(): Promise<void>;
  search(query: string): Promise<{ results: { data(): Promise<PagefindResult> }[] }>;
}

export function createDocsSearch(
  load: () => Promise<PagefindModule>,
  render: (results: PagefindResult[], query: string) => void,
  unavailable: () => void
) {
  let index: Promise<PagefindModule> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let revision = 0;

  function prepare() {
    index ??= load().catch((error) => {
      index = undefined;
      throw error;
    });
    return index;
  }

  function update(value: string) {
    const current = ++revision;
    clearTimeout(timer);
    const query = value.trim();
    render([], "");
    if (!query) return;

    timer = setTimeout(async () => {
      try {
        const pagefind = await prepare();
        if (current !== revision) return;
        const { results } = await pagefind.search(query);
        if (current !== revision) return;
        const pages = await Promise.all(results.slice(0, 8).map((result) => result.data()));
        if (current === revision) render(pages, query);
      } catch {
        if (current === revision) unavailable();
      }
    }, 150);
  }

  return { prepare, update };
}

function excerptText(text: string) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

export function parseExcerpt(html: string) {
  const fragment = document.createDocumentFragment();
  for (const part of html.split(/(<mark>.*?<\/mark>)/g)) {
    const match = part.match(/^<mark>(.*?)<\/mark>$/);
    if (match) {
      const mark = document.createElement("mark");
      mark.textContent = excerptText(match[1]);
      fragment.append(mark);
    } else {
      fragment.append(excerptText(part));
    }
  }
  return fragment;
}
