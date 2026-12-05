/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, act } from "@testing-library/react";

// upchunk is replaced by a probe that records the OPTIONS it was created with
// and lets the test drive its events. The options are the subject here: issue
// #130 was caused entirely by one of them being left at its default.
const chunk = vi.hoisted(() => ({
  options: [] as Record<string, unknown>[],
  handlers: {} as Record<string, (e: unknown) => void>,
  aborts: 0,
}));

vi.mock("@mux/upchunk", () => ({
  createUpload: (options: Record<string, unknown>) => {
    chunk.options.push(options);
    chunk.handlers = {};
    return {
      on: (event: string, cb: (e: unknown) => void) => {
        chunk.handlers[event] = cb;
      },
      abort: () => {
        chunk.aborts += 1;
      },
    };
  },
}));

// The two server actions arrive as props (bound to the episode by the page).
const server = {
  createUpload: vi.fn(),
  markReprocessing: vi.fn(),
};

const nav = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));

vi.mock("@/lib/i18n/admin-client", async () => {
  const { ru } = await import("@/lib/i18n/admin-dictionaries");
  return { useAdminT: () => ru };
});

import { en, ru } from "@/lib/i18n/admin-dictionaries";
import { UploadWidget } from "./upload-widget";

const tw = ru.uploadWidget;

type Row = {
  episodeStatus?: "processing" | "ready" | "errored";
  assetId?: string | null;
  liveOnSite?: boolean;
};

// A row as the page hands it over. The default is a brand-new episode: the
// status column defaults to `processing`, and there is no asset.
function widget({ episodeStatus = "processing", assetId = null, liveOnSite = false }: Row = {}) {
  return (
    <UploadWidget
      episodeStatus={episodeStatus}
      assetId={assetId}
      liveOnSite={liveOnSite}
      createUpload={server.createUpload}
      markReprocessing={server.markReprocessing}
    />
  );
}

function videoFile(name = "episode-4.mp4", type = "video/mp4") {
  return new File(["x"], name, { type });
}

async function pick(file: File) {
  const input = document.querySelector("input[type=file]") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function click(label: string) {
  await act(async () => {
    screen.getByText(label).click();
  });
}

// Pick a file and press the button that starts the upload.
async function startUpload(row: Row = {}) {
  const view = render(widget(row));
  await pick(videoFile());
  await click(row.episodeStatus === "ready" ? tw.replaceVideo : tw.startUpload);
  return view;
}

async function finishChunks() {
  await act(async () => {
    await chunk.handlers.success?.(undefined);
  });
}

beforeEach(() => {
  chunk.options = [];
  chunk.handlers = {};
  chunk.aborts = 0;
  server.createUpload.mockReset().mockResolvedValue({
    ok: true,
    uploadUrl: "https://storage.example/upload",
    uploadId: "up-1",
  });
  server.markReprocessing.mockReset().mockResolvedValue({ ok: true });
  nav.refresh.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("UploadWidget — устойчивость к обрыву связи", () => {
  it("считает сетевой обрыв (статус 0) поводом повторить, а не сдаться", async () => {
    await startUpload();
    const codes = chunk.options[0].retryCodes as number[];
    // Ровно эта строка — исправление #130. По умолчанию upchunk повторяет
    // только [408,502,503,504], а обрыв XHR помечает нулём: без нуля в списке
    // библиотека объявляет разрыв фатальным и не тратит ни одной попытки.
    expect(codes).toContain(0);
    expect(chunk.options[0].attempts as number).toBeGreaterThan(5);
  });

  it("ограничивает размер куска сверху, чтобы обрыв не обесценивал полгигабайта", async () => {
    await startUpload();
    const o = chunk.options[0];
    expect(o.dynamicChunkSize).toBe(true);
    // Дефолтный потолок библиотеки — около 500 МБ.
    expect(o.maxChunkSize as number).toBeLessThanOrEqual(20480);
    expect((o.minChunkSize as number) % 256).toBe(0);
    expect((o.chunkSize as number) % 256).toBe(0);
  });

  it("шлёт файл на ссылку, которую выдал сервер", async () => {
    await startUpload();
    expect(chunk.options[0].endpoint).toBe("https://storage.example/upload");
  });

  it("во время повторов показывает прогресс, а не ошибку", async () => {
    await startUpload();
    await act(async () => {
      chunk.handlers.progress?.({ detail: 5 } as unknown);
      chunk.handlers.attemptFailure?.({ detail: { attemptsLeft: 7 } } as unknown);
    });
    expect(screen.getByText(tw.retryingChunk(7))).toBeTruthy();
    expect(screen.queryByText(tw.uploadFailed)).toBeNull();
  });

  it("исчерпав попытки, объясняет что делать и предлагает повтор", async () => {
    await startUpload();
    await act(async () => {
      chunk.handlers.error?.({
        detail: { message: "Server responded with 0. Stopping upload." },
      } as unknown);
    });
    expect(screen.getByText(tw.uploadFailed)).toBeTruthy();
    expect(screen.getByText(tw.uploadFailedHint)).toBeTruthy();
    expect(screen.getByText(tw.tryAgain)).toBeTruthy();
    // Сырой текст библиотеки сохранён, но убран под disclosure.
    expect(screen.getByText(/Server responded with 0/)).toBeTruthy();
  });

  it("гасит экземпляр при ошибке — иначе он оживёт сам при возврате сети", async () => {
    await startUpload();
    await act(async () => {
      chunk.handlers.error?.({ detail: { message: "boom" } } as unknown);
    });
    // upchunk на всю жизнь вешает слушатели online/offline и не снимает их.
    expect(chunk.aborts).toBe(1);
  });

  it("успешная загрузка отмечает эпизод обрабатываемым — с id ЭТОЙ загрузки", async () => {
    await startUpload();
    await finishChunks();
    // По id загрузки сервер узнаёт, какой ассет Mux из неё сделал.
    expect(server.markReprocessing).toHaveBeenCalledWith("up-1");
    expect(screen.queryByText(tw.uploadFailed)).toBeNull();
  });

  it("«Убрать» после сбоя возвращает виджет в исходное состояние", async () => {
    await startUpload();
    await act(async () => {
      chunk.handlers.progress?.({ detail: 12 } as unknown);
      chunk.handlers.error?.({ detail: { message: "boom" } } as unknown);
    });
    // Кнопка появляется только когда работа не идёт — во время загрузки
    // отменить нечем (отдельный пробел в интерфейсе, не в этой правке).
    await click(tw.remove);
    expect(screen.queryByText("episode-4.mp4")).toBeNull();
    expect(screen.queryByText(tw.uploadFailed)).toBeNull();
  });

  it("«Закрыть» убирает ошибку вместе с техническими деталями", async () => {
    await startUpload();
    await act(async () => {
      chunk.handlers.error?.({ detail: { message: "Server responded with 0." } } as unknown);
    });
    await click(tw.dismiss);
    expect(screen.queryByText(tw.uploadFailed)).toBeNull();
    expect(screen.queryByText(/Server responded with 0/)).toBeNull();
  });

  it("обе локали умеют сказать про повтор", () => {
    // Английская половина словаря — тоже код: функция с подстановкой.
    expect(tw.retryingChunk(3)).toContain("3");
    expect(en.uploadWidget.retryingChunk(3)).toContain("3");
  });

  it("пока идёт загрузка, предупреждает перед закрытием вкладки — прогресс живёт только в ней", async () => {
    await startUpload();
    const leaving = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);

    // Загрузка закончилась — держать вкладку больше незачем.
    await finishChunks();
    const later = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });

  it("повтор запрашивает НОВУЮ ссылку, а не переиспользует протухшую", async () => {
    await startUpload();
    expect(server.createUpload).toHaveBeenCalledTimes(1);
    await act(async () => {
      chunk.handlers.error?.({ detail: { message: "boom" } } as unknown);
    });
    await click(tw.tryAgain);
    expect(server.createUpload).toHaveBeenCalledTimes(2);
  });
});

// Ошибки двух серверных шагов (#512). В проде текст брошенного действия
// замаскирован («Minified React error #441…»), в разработке он английский:
// заголовок ошибки — всегда наш, из словаря.
describe("UploadWidget — ошибки говорят на языке админки", () => {
  it("Mux не принял запрос: своя фраза, файл не отправлялся, подсказка про «загружен не полностью» не показана", async () => {
    server.createUpload.mockResolvedValue({ ok: false, code: "mux_unavailable" });
    await startUpload();

    expect(screen.getByRole("alert").textContent).toContain(tw.muxUnavailable);
    expect(chunk.options).toHaveLength(0);
    expect(screen.queryByText(tw.uploadFailedHint)).toBeNull();
    // Повтор снова спрашивает сервер.
    await click(tw.tryAgain);
    expect(server.createUpload).toHaveBeenCalledTimes(2);
  });

  it("брошенное действие: в заголовке наша фраза, сырой текст — только под «Техническими деталями», и там дайджест", async () => {
    server.createUpload.mockRejectedValue(
      Object.assign(new Error("Minified React error #441; visit https://react.dev/errors/441"), {
        digest: "4219756871",
      }),
    );
    await startUpload();

    const alert = screen.getByRole("alert");
    expect(alert.querySelector("p")?.textContent).toBe(tw.failedToStartUpload);
    expect(alert.textContent).not.toContain("Minified React error");
    // Дайджест — ключ к строке в серверном логе.
    expect(alert.querySelector("details")?.textContent).toContain("digest 4219756871");
  });

  it("без дайджеста под деталями остаётся сообщение — так видно ошибку в разработке", async () => {
    server.createUpload.mockRejectedValue(new Error("fetch failed"));
    await startUpload();

    const alert = screen.getByRole("alert");
    expect(alert.querySelector("p")?.textContent).toBe(tw.failedToStartUpload);
    expect(alert.querySelector("details")?.textContent).toContain("fetch failed");
  });

  it("брошено не Error — деталей нет вовсе", async () => {
    server.createUpload.mockRejectedValue("nope");
    await startUpload();

    expect(screen.getByRole("alert").querySelector("details")).toBeNull();
  });

  it("новая ошибка не тащит за собой детали предыдущей", async () => {
    await startUpload();
    await act(async () => {
      chunk.handlers.error?.({ detail: { message: "Server responded with 0." } } as unknown);
    });
    server.createUpload.mockResolvedValue({ ok: false, code: "mux_unavailable" });
    await click(tw.tryAgain);

    expect(screen.getByRole("alert").textContent).toContain(tw.muxUnavailable);
    expect(screen.queryByText(/Server responded with 0/)).toBeNull();
  });

  it("последний шаг не удался: файл уже в Mux — повтор повторяет ТОЛЬКО этот шаг", async () => {
    server.markReprocessing.mockResolvedValueOnce({ ok: false });
    await startUpload();
    await finishChunks();

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(tw.uploadFinishedButMarkFailed);
    // Правда про этот шаг: файл загружен целиком, заново грузить не надо.
    expect(alert.textContent).toContain(tw.markFailedHint);
    expect(alert.textContent).not.toContain(tw.uploadFailedHint);

    await click(tw.tryAgain);

    expect(server.markReprocessing).toHaveBeenCalledTimes(2);
    expect(server.markReprocessing).toHaveBeenLastCalledWith("up-1");
    // Ни новой ссылки, ни новой загрузки файла.
    expect(server.createUpload).toHaveBeenCalledTimes(1);
    expect(chunk.options).toHaveLength(1);
    expect(screen.getByText(tw.transcodingWait)).toBeTruthy();
  });

  it("последний шаг бросил исключение: та же наша фраза, дайджест под деталями", async () => {
    server.markReprocessing.mockRejectedValue(
      Object.assign(new Error("Minified React error #441"), { digest: "77" }),
    );
    await startUpload();
    await finishChunks();

    const alert = screen.getByRole("alert");
    expect(alert.querySelector("p")?.textContent).toBe(tw.uploadFinishedButMarkFailed);
    expect(alert.querySelector("details")?.textContent).toContain("digest 77");
  });
});

describe("UploadWidget — какие файлы берёт", () => {
  it("берёт контейнер, которому браузер не дал типа: решает расширение", async () => {
    // File API оставляет type пустым, если ОС не знает расширение, —
    // обычный случай для перетащенного .mkv.
    render(widget());
    await pick(videoFile("episode-4.mkv", ""));

    expect(screen.getByText("episode-4.mkv")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("берёт файл, перетащенный на зону, — там фильтра выбора файлов нет вовсе", async () => {
    render(widget());
    const zone = screen.getByText(tw.browse).closest("label")!;
    const file = videoFile("master.mxf", "application/mxf");
    await act(async () => {
      fireEvent.dragOver(zone);
    });
    // Зона подсвечена, пока файл над ней.
    expect(zone.className).toContain("border-gold/70");
    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: { files: [file] } });
    });

    expect(screen.getByText("master.mxf")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("снимает подсветку, когда файл унесли с зоны, и не падает на пустом сбросе", async () => {
    render(widget());
    const zone = screen.getByText(tw.browse).closest("label")!;
    await act(async () => {
      fireEvent.dragOver(zone);
      fireEvent.dragLeave(zone);
    });
    expect(zone.className).not.toContain("border-gold/70");

    await act(async () => {
      fireEvent.drop(zone, { dataTransfer: { files: [] } });
    });
    expect(screen.getByText(tw.browse)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("показывает размер большого мастера в гигабайтах", async () => {
    render(widget());
    const big = videoFile();
    Object.defineProperty(big, "size", { value: 3 * 1_073_741_824 });
    await pick(big);
    expect(screen.getByText("3.00 GB")).toBeTruthy();
  });

  it("не берёт то, что не видео, — и говорит, какие форматы подойдут", async () => {
    render(widget());
    await pick(videoFile("notes.txt", "text/plain"));

    expect(screen.getByRole("alert").textContent).toContain(tw.invalidVideoFile);
    expect(screen.queryByText("notes.txt")).toBeNull();
    // Загружать нечего — и повторять нечего.
    expect(screen.queryByText(tw.tryAgain)).toBeNull();
  });
});

// Что видит админ, пока ничего не загружается (#136, #512). Статус строки
// по умолчанию `processing`, поэтому сам по себе он не отличает «видео не
// было» от «видео обрабатывается» — отличает id ассета Mux.
describe("UploadWidget — состояние эпизода в покое", () => {
  it("у нового эпизода без видео не говорит, что видео «уже загружено»", () => {
    render(widget({ episodeStatus: "processing", assetId: null }));

    expect(screen.queryByText(tw.processingBanner)).toBeNull();
    expect(screen.getByText(tw.browse)).toBeTruthy();
  });

  it("у эпизода в обработке показывает «это не ошибка», а не голую драг-зону", () => {
    render(widget({ episodeStatus: "processing", assetId: "asset-1" }));
    expect(screen.getByText(tw.processingBanner)).toBeTruthy();
  });

  it("при статусе errored честно предлагает перезалить", () => {
    render(widget({ episodeStatus: "errored", assetId: "asset-1" }));
    expect(screen.getByText(tw.erroredBanner)).toBeTruthy();
  });

  it("у готового эпизода — ни баннера обработки, ни ошибки", () => {
    render(widget({ episodeStatus: "ready", assetId: "asset-1" }));
    expect(screen.queryByText(tw.processingBanner)).toBeNull();
    expect(screen.queryByText(tw.erroredBanner)).toBeNull();
  });

  it("обещание «страница обновится сама» выполняется и на повторном заходе", async () => {
    vi.useFakeTimers();
    try {
      // Страницу открыли посреди обработки: в этой вкладке ничего не грузили.
      const view = render(widget({ episodeStatus: "processing", assetId: "asset-1" }));
      await act(async () => {
        vi.advanceTimersByTime(31_000);
      });
      expect(nav.refresh.mock.calls.length).toBeGreaterThanOrEqual(3);

      const before = nav.refresh.mock.calls.length;
      view.rerender(widget({ episodeStatus: "ready", assetId: "asset-1" }));
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(nav.refresh.mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("новый эпизод без видео страницу не поллит — ждать нечего", async () => {
    vi.useFakeTimers();
    try {
      render(widget({ episodeStatus: "processing", assetId: null }));
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(nav.refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("UploadWidget — после загрузки", () => {
  it("говорит об успехе и что страницу можно закрыть", async () => {
    await startUpload();
    await finishChunks();
    expect(screen.getByText(tw.transcodingWait)).toBeTruthy();
  });

  it("пока эпизод обрабатывается — поллит страницу, при готовности перестаёт", async () => {
    vi.useFakeTimers();
    try {
      const view = await startUpload();
      await finishChunks();

      await act(async () => {
        vi.advanceTimersByTime(31_000);
      });
      expect(nav.refresh.mock.calls.length).toBeGreaterThanOrEqual(3);

      // Вебхук перевёл строку в ready → refresh перерендерил страницу с новым
      // пропом. Поллинг обязан остановиться.
      const before = nav.refresh.mock.calls.length;
      view.rerender(widget({ episodeStatus: "ready", assetId: "asset-new" }));
      expect(screen.getByText(tw.transcodingDone)).toBeTruthy();
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(nav.refresh.mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("потерянный вебхук не оставляет поллинг работать вечно", async () => {
    vi.useFakeTimers();
    try {
      await startUpload();
      await finishChunks();

      // 15 минут — потолок: после него интервал глушит сам себя, даже если
      // строка так и не перешла в ready (вебхук потерян).
      await act(async () => {
        vi.advanceTimersByTime(15 * 60_000 + 1000);
      });
      const atCeiling = nav.refresh.mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
      expect(nav.refresh.mock.calls.length).toBe(atCeiling);
    } finally {
      vi.useRealTimers();
    }
  });

  it("замена видео у ГОТОВОГО эпизода: «Готово» не раньше, чем готово НОВОЕ видео", async () => {
    vi.useFakeTimers();
    try {
      // Строка: ready со старым ассетом. Сразу после загрузки страница ещё
      // не перерисована — статус всё ещё `ready`, но он про СТАРОЕ видео.
      // Раньше виджет читал его буквально и через секунду после загрузки
      // объявлял «Готово», не поллил, а эпизод стоял без видео.
      const view = await startUpload({ episodeStatus: "ready", assetId: "asset-old" });
      await finishChunks();

      expect(screen.getByText(tw.transcodingWait)).toBeTruthy();
      expect(screen.queryByText(tw.transcodingDone)).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(21_000);
      });
      expect(nav.refresh.mock.calls.length).toBeGreaterThanOrEqual(2);

      // Страница перерисовалась: строка в обработке с новым ассетом.
      view.rerender(widget({ episodeStatus: "processing", assetId: "asset-new" }));
      expect(screen.getByText(tw.transcodingWait)).toBeTruthy();

      // Mux закончил.
      view.rerender(widget({ episodeStatus: "ready", assetId: "asset-new" }));
      expect(screen.getByText(tw.transcodingDone)).toBeTruthy();
      const before = nav.refresh.mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(nav.refresh.mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("перезаливка поверх эпизода с ошибкой: старая ошибка — не про новый файл", async () => {
    await startUpload({ episodeStatus: "errored", assetId: "asset-broken" });
    await finishChunks();

    expect(screen.getByText(tw.transcodingWait)).toBeTruthy();
    expect(screen.queryByText(tw.erroredBanner)).toBeNull();
  });

  it("Mux не смог обработать новый файл: говорит об ошибке и перестаёт поллить", async () => {
    vi.useFakeTimers();
    try {
      const view = await startUpload();
      await finishChunks();

      // Раньше виджет знал только про `ready`: при ошибке обработки он
      // продолжал писать «идёт обработка… страницу можно закрыть» и поллил
      // до 15-минутного потолка.
      view.rerender(widget({ episodeStatus: "errored", assetId: "asset-new" }));
      expect(screen.getByText(tw.erroredBanner)).toBeTruthy();
      expect(screen.queryByText(tw.transcodingWait)).toBeNull();

      const before = nav.refresh.mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(nav.refresh.mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });
});

// Замена видео у готового эпизода отключает прежнее в ту же секунду, когда
// новый файл догрузился (#512) — об этом сказано ДО нажатия.
describe("UploadWidget — предупреждение перед заменой", () => {
  it("у эпизода на сайте: он пропадёт с сайта до конца обработки", async () => {
    render(widget({ episodeStatus: "ready", assetId: "asset-1", liveOnSite: true }));
    await pick(videoFile());

    expect(screen.getByRole("note").textContent).toBe(tw.replaceLiveWarning);
    // И кнопка называет действие своим именем.
    expect(screen.getByRole("button", { name: tw.replaceVideo })).toBeTruthy();
    expect(screen.queryByRole("button", { name: tw.startUpload })).toBeNull();
  });

  it("у готового эпизода неопубликованного сериала — без слов про сайт", async () => {
    render(widget({ episodeStatus: "ready", assetId: "asset-1", liveOnSite: false }));
    await pick(videoFile());

    expect(screen.getByRole("note").textContent).toBe(tw.replaceReadyWarning);
  });

  it("у эпизода без готового видео предупреждать не о чем", async () => {
    render(widget());
    await pick(videoFile());

    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.getByRole("button", { name: tw.startUpload })).toBeTruthy();
  });

  it("предупреждение — до нажатия: пока не нажато, сервер не тронут", async () => {
    render(widget({ episodeStatus: "ready", assetId: "asset-1", liveOnSite: true }));
    await pick(videoFile());

    expect(server.createUpload).not.toHaveBeenCalled();
    expect(server.markReprocessing).not.toHaveBeenCalled();
  });
});
