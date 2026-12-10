/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, act, waitFor, within } from "@testing-library/react";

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

// The server actions arrive as props (bound to the episode by the page).
const server = {
  createUpload: vi.fn(),
  markReprocessing: vi.fn(),
  discard: vi.fn(),
  reconcile: vi.fn(),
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
  pendingUploadId?: string | null;
  pendingAssetId?: string | null;
  durationSeconds?: number | null;
};

// A row as the page hands it over. The default is a brand-new episode: the
// status column defaults to `processing`, and there is no asset.
function widget({
  episodeStatus = "processing",
  assetId = null,
  liveOnSite = false,
  pendingUploadId = null,
  pendingAssetId = null,
  durationSeconds = null,
}: Row = {}) {
  return (
    <UploadWidget
      episodeStatus={episodeStatus}
      assetId={assetId}
      liveOnSite={liveOnSite}
      pendingUploadId={pendingUploadId}
      pendingAssetId={pendingAssetId}
      durationSeconds={durationSeconds}
      createUpload={server.createUpload}
      markReprocessing={server.markReprocessing}
      discardAction={server.discard}
      reconcileAction={server.reconcile}
    />
  );
}

/** A playable episode on asset a0, 10:00 long — `over` applied. */
const live = (over: Row = {}): Row => ({
  episodeStatus: "ready",
  assetId: "asset-0",
  liveOnSite: true,
  durationSeconds: 600,
  ...over,
});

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
    replacing: false,
  });
  server.markReprocessing.mockReset().mockResolvedValue({ ok: true, replacing: false });
  server.discard.mockReset().mockResolvedValue({ ok: true, outcome: "discarded" });
  server.reconcile.mockReset().mockResolvedValue({ ok: true, outcome: "nothing" });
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
    // По id загрузки сервер узнаёт, какой ассет Mux из неё сделал; второй
    // аргумент — что ответил первый шаг: замена это или нет (#542).
    expect(server.markReprocessing).toHaveBeenCalledWith("up-1", false);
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
    expect(server.markReprocessing).toHaveBeenLastCalledWith("up-1", false);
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

  it("потерянный вебхук не оставляет поллинг работать вечно — на потолке один раз спрашивает Mux", async () => {
    vi.useFakeTimers();
    try {
      await startUpload();
      await finishChunks();

      // 60 минут — потолок (4K-мастер обрабатывается десятки минут): после
      // него интервал глушит сам себя, даже если строка так и не перешла в
      // ready (вебхук потерян), а вместо поллинга — одна сверка с Mux.
      await act(async () => {
        vi.advanceTimersByTime(59 * 60_000);
      });
      expect(server.reconcile).not.toHaveBeenCalled();
      await act(async () => {
        vi.advanceTimersByTime(2 * 60_000);
      });
      expect(server.reconcile).toHaveBeenCalledTimes(1);
      const atCeiling = nav.refresh.mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
      expect(nav.refresh.mock.calls.length).toBe(atCeiling);
      expect(server.reconcile).toHaveBeenCalledTimes(1);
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

// Что будет при замене готового видео, сказано ДО нажатия (#512). С #542 —
// что прежнее видео остаётся на сайте, пока новое обрабатывается.
describe("UploadWidget — предупреждение перед заменой", () => {
  it("у эпизода на сайте: текущее видео остаётся на сайте до переключения", async () => {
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

// Замена видео у эпизода на сайте (#542): прежнее видео играет, пока новое
// обрабатывается, и эпизод переключается сам. Виджет читает не статус
// строки (он всё время `ready`), а «ожидающие» колонки и id ассета.
const tu = ru.adminUi;

async function startReplacement(row: Row = live()) {
  server.createUpload.mockResolvedValue({
    ok: true,
    uploadUrl: "https://storage.example/upload",
    uploadId: "up-1",
    replacing: true,
  });
  server.markReprocessing.mockResolvedValue({ ok: true, replacing: true });
  const view = render(widget(row));
  await pick(videoFile());
  await click(tw.replaceVideo);
  await finishChunks();
  return view;
}

describe("UploadWidget — замена видео без простоя (#542)", () => {
  it("второй шаг узнаёт, что это замена — ответ первого шага", async () => {
    await startReplacement();
    expect(server.markReprocessing).toHaveBeenCalledWith("up-1", true);
  });

  it("T-U1: «новая версия на сайте» — только когда сменился ассет; с изменённой длительностью — строка про отметки", async () => {
    vi.useFakeTimers();
    try {
      const view = await startReplacement();
      // Страница ещё не догнала: строка прежняя. Это НЕ «отменено» и не «готово».
      expect(screen.getByText(tu.replacementProcessingLine)).toBeTruthy();
      expect(screen.queryByText(tw.replacementDiscarded)).toBeNull();
      expect(screen.queryByText(tw.transcodingDone)).toBeNull();

      view.rerender(widget(live({ pendingUploadId: "up-1" })));
      view.rerender(widget(live({ pendingUploadId: "up-1", pendingAssetId: "b1" })));
      expect(screen.getByText(tu.replacementProcessingLine)).toBeTruthy();

      // Вебхук переключил строку одной записью.
      view.rerender(widget(live({ assetId: "b1", durationSeconds: 610 })));
      expect(screen.getByText(tw.replacementLive)).toBeTruthy();
      expect(screen.getByRole("note").textContent).toBe(tw.durationChanged("10:00", "10:10"));

      const before = nav.refresh.mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
      expect(nav.refresh.mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("T-U1: та же длительность (в пределах 2 с) — строки про отметки нет", async () => {
    const view = await startReplacement();
    view.rerender(widget(live({ assetId: "b1", durationSeconds: 601 })));
    expect(screen.getByText(tw.replacementLive)).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("короткий ролик переключился раньше второго шага: всё равно «новая версия на сайте» и строка про отметки", async () => {
    // Первый шаг: замена. Второй застал ассет уже живым и ответил replacing:false.
    server.createUpload.mockResolvedValue({
      ok: true,
      uploadUrl: "https://storage.example/upload",
      uploadId: "up-1",
      replacing: true,
    });
    server.markReprocessing.mockResolvedValue({ ok: true, replacing: false });
    const view = render(widget(live()));
    await pick(videoFile());
    await click(tw.replaceVideo);
    await finishChunks();

    view.rerender(widget(live({ assetId: "b1", durationSeconds: 540 })));
    expect(screen.getByText(tw.replacementLive)).toBeTruthy();
    expect(screen.queryByText(tw.transcodingDone)).toBeNull();
    expect(screen.getByRole("note").textContent).toBe(tw.durationChanged("10:00", "9:00"));
  });

  it("загрузку усыновили как замену (первое видео стало готово во время неё): живое видео — не новая версия", async () => {
    vi.useFakeTimers();
    try {
      // Строка без видео: первый шаг — не замена.
      server.markReprocessing.mockResolvedValue({
        ok: true,
        replacing: true,
        liveAssetId: "a1",
        liveDurationSeconds: 600,
      });
      const view = await startUpload();
      await finishChunks();

      // Строка стала R(a1) с этой загрузкой в слоте: новая версия ещё обрабатывается.
      view.rerender(widget(live({ assetId: "a1", pendingUploadId: "up-1", pendingAssetId: "a2" })));
      expect(screen.queryByText(tw.replacementLive)).toBeNull();
      expect(screen.getByText(tu.replacementProcessingLine)).toBeTruthy();
      const before = nav.refresh.mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(31_000);
      });
      expect(nav.refresh.mock.calls.length).toBeGreaterThan(before);

      // Вебхук переключил на a2.
      view.rerender(widget(live({ assetId: "a2", durationSeconds: 600 })));
      expect(screen.getByText(tw.replacementLive)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("T-U2: Mux не смог обработать новый файл — красная строка, прежнее видео на месте, «Скрыть»", async () => {
    const view = await startReplacement();
    view.rerender(widget(live({ pendingUploadId: "up-1", pendingAssetId: "b1" })));
    view.rerender(widget(live({ pendingAssetId: "b1" })));

    const line = screen.getAllByText(tu.replacementFailedLine)[0];
    expect(line.className).toContain("text-admin-red");
    expect(screen.getByText(tu.replacementFailed)).toBeTruthy();
    expect(screen.getByRole("button", { name: tw.dismissNewVersion })).toBeTruthy();
    // Проверять в Mux нечего: результат известен.
    expect(screen.queryByRole("button", { name: tw.checkWithMux })).toBeNull();
  });

  it("T-U2: ошибка ПРЕДЫДУЩЕЙ новой версии — не про этот файл", async () => {
    // На строке висела R·F(b0); эта загрузка заняла слот, страница ещё не догнала.
    const view = await startReplacement(live({ pendingAssetId: "b0" }));
    view.rerender(widget(live({ pendingAssetId: "b0" })));
    expect(screen.queryByText(tw.replacementLive)).toBeNull();
    expect(screen.getByText(tu.replacementProcessingLine)).toBeTruthy();
  });

  it("T-U3: более новая загрузка заняла слот — «эту загрузку заменила более новая»", async () => {
    const view = await startReplacement();
    view.rerender(widget(live({ pendingUploadId: "up-2" })));
    expect(screen.getByText(tw.replacementSuperseded)).toBeTruthy();
  });

  it("T-U3: сервер сам ответил «вытеснена»", async () => {
    server.markReprocessing.mockResolvedValue({ ok: true, replacing: true, superseded: true });
    const view = render(widget(live()));
    server.createUpload.mockResolvedValue({
      ok: true,
      uploadUrl: "https://storage.example/upload",
      uploadId: "up-1",
      replacing: true,
    });
    await pick(videoFile());
    await click(tw.replaceVideo);
    await finishChunks();
    view.rerender(widget(live()));
    expect(screen.getByText(tw.replacementSuperseded)).toBeTruthy();
  });

  it("T-U4: новую версию отменили (в другой вкладке) — «отменена», без поллинга", async () => {
    vi.useFakeTimers();
    try {
      const view = await startReplacement();
      view.rerender(widget(live({ pendingUploadId: "up-1", pendingAssetId: "b1" })));
      view.rerender(widget(live()));
      expect(screen.getByText(tw.replacementDiscarded)).toBeTruthy();
      const before = nav.refresh.mock.calls.length;
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
      expect(nav.refresh.mock.calls.length).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("T-U5: повторный заход в R·P и в R·U поллит страницу — раз в 30 секунд, не в 10", async () => {
    vi.useFakeTimers();
    try {
      for (const row of [
        live({ pendingUploadId: "u", pendingAssetId: "b" }),
        live({ pendingUploadId: "u" }),
      ]) {
        nav.refresh.mockReset();
        const view = render(widget(row));
        await act(async () => {
          vi.advanceTimersByTime(25_000);
        });
        expect(nav.refresh).not.toHaveBeenCalled();
        await act(async () => {
          vi.advanceTimersByTime(36_000);
        });
        expect(nav.refresh).toHaveBeenCalledTimes(2);
        view.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("T-U5: эпизод на сайте без новой версии страницу не поллит", async () => {
    vi.useFakeTimers();
    try {
      render(widget(live()));
      await act(async () => {
        vi.advanceTimersByTime(120_000);
      });
      expect(nav.refresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("T-U6: пока новая версия обрабатывается, второй файл не выбрать — и сказано почему", () => {
    render(widget(live({ pendingUploadId: "u", pendingAssetId: "b" })));
    const input = document.querySelector("input[type=file]") as HTMLInputElement;
    expect(input.disabled).toBe(true);
    expect(screen.queryByText(tw.browse)).toBeNull();
    expect(screen.getAllByText(tw.replacementInProgress).length).toBeGreaterThan(0);
    expect(screen.getByText(tu.replacementProcessing)).toBeTruthy();
    expect(screen.getByText(tu.replacementProcessingLine)).toBeTruthy();
  });

  it("T-U6: сервер отказал — новая версия уже обрабатывается (другая вкладка): своя фраза и обновление страницы", async () => {
    server.createUpload.mockResolvedValue({ ok: false, code: "replacement_in_progress" });
    render(widget(live()));
    await pick(videoFile());
    await click(tw.replaceVideo);
    expect(screen.getByRole("alert").textContent).toContain(tw.replacementInProgress);
    expect(nav.refresh).toHaveBeenCalled();
    expect(chunk.options).toHaveLength(0);
  });

  it("не удалось записать начало замены — своя фраза, файл не отправлялся", async () => {
    server.createUpload.mockResolvedValue({ ok: false, code: "start_failed" });
    render(widget(live()));
    await pick(videoFile());
    await click(tw.replaceVideo);
    expect(screen.getByRole("alert").textContent).toContain(tw.startFailed);
    expect(chunk.options).toHaveLength(0);
  });

  it("T-U7: на потолке поллинга один раз спрашивает Mux; «ещё обрабатывается» — говорит, что Mux не подтвердил", async () => {
    vi.useFakeTimers();
    server.reconcile.mockResolvedValue({ ok: true, outcome: "processing" });
    try {
      render(widget(live({ pendingUploadId: "u", pendingAssetId: "b" })));
      expect(screen.queryByText(tw.notConfirmed)).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(61 * 60_000);
      });
      expect(server.reconcile).toHaveBeenCalledTimes(1);
      expect(screen.getByText(tw.notConfirmed)).toBeTruthy();
      // Обе кнопки на месте.
      expect(screen.getByRole("button", { name: tw.checkWithMux })).toBeTruthy();
      expect(screen.getByRole("button", { name: tw.discardNewVersion })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("T-U7: Mux не ответил на потолке — тоже «не подтвердил»", async () => {
    vi.useFakeTimers();
    server.reconcile.mockResolvedValue({ ok: false, code: "mux_unavailable" });
    try {
      render(widget(live({ pendingUploadId: "u" })));
      await act(async () => {
        vi.advanceTimersByTime(61 * 60_000);
      });
      expect(screen.getByText(tw.notConfirmed)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("сервер не смог спросить Mux при отметке — «не подтвердил» сразу", async () => {
    server.markReprocessing.mockResolvedValue({ ok: true, replacing: false, unconfirmed: true });
    const view = await startUpload();
    await finishChunks();
    view.rerender(widget({ episodeStatus: "processing", assetId: null }));
    expect(screen.getByText(tw.notConfirmed)).toBeTruthy();
  });
});

describe("UploadWidget — «Проверить в Mux» и отмена новой версии", () => {
  it("«Проверить в Mux» спрашивает сервер и говорит, что ответил Mux", async () => {
    render(widget(live({ pendingUploadId: "u", pendingAssetId: "b" })));

    server.reconcile.mockResolvedValueOnce({ ok: true, outcome: "processing" });
    await click(tw.checkWithMux);
    expect(server.reconcile).toHaveBeenCalledTimes(1);
    expect(screen.getByText(tw.checkStillProcessing)).toBeTruthy();

    server.reconcile.mockResolvedValueOnce({ ok: true, outcome: "promoted" });
    await click(tw.checkWithMux);
    expect(screen.getByText(tw.replacementLive)).toBeTruthy();

    server.reconcile.mockResolvedValueOnce({ ok: false, code: "mux_unavailable" });
    await click(tw.checkWithMux);
    expect(screen.getByText(tw.checkUnavailable).className).toContain("text-admin-red");

    server.reconcile.mockRejectedValueOnce(new Error("Minified React error #441"));
    await click(tw.checkWithMux);
    expect(screen.getByText(tw.checkUnavailable)).toBeTruthy();
  });

  it("в R·U «Проверить в Mux» есть, отмены нет — отменять пока нечего", async () => {
    render(widget(live({ pendingUploadId: "u" })));
    expect(screen.getByText(tu.replacementUploading)).toBeTruthy();
    server.reconcile.mockResolvedValueOnce({ ok: true, outcome: "uploading" });
    await click(tw.checkWithMux);
    expect(screen.getByText(tw.checkStillUploading)).toBeTruthy();
    expect(screen.queryByRole("button", { name: tw.discardNewVersion })).toBeNull();
  });

  async function confirmDiscard(label: string) {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: label }));
    });
    const dialog = await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: label }));
    });
    return dialog;
  }

  it("«Отменить новую версию» — только после подтверждения, и только показанной версии", async () => {
    render(widget(live({ pendingUploadId: "u", pendingAssetId: "b1" })));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: tw.discardNewVersion }));
    });
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(tw.discardConfirm);
    expect(server.discard).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: tw.discardNewVersion }));
    });
    await waitFor(() => expect(server.discard).toHaveBeenCalledWith("b1"));
    expect(await screen.findByText(tw.replacementDiscarded)).toBeTruthy();
  });

  it("«Скрыть» у упавшей новой версии — своё подтверждение", async () => {
    render(widget(live({ pendingAssetId: "b1" })));
    const dialog = await confirmDiscard(tw.dismissNewVersion);
    expect(dialog.textContent).toContain(tw.dismissConfirm);
    await waitFor(() => expect(server.discard).toHaveBeenCalledWith("b1"));
  });

  it("отмена опоздала: версия уже на сайте — так и сказано; устаревшая страница — тоже", async () => {
    server.discard.mockResolvedValueOnce({ ok: true, outcome: "promoted" });
    const view = render(widget(live({ pendingUploadId: "u", pendingAssetId: "b1" })));
    await confirmDiscard(tw.discardNewVersion);
    expect(await screen.findByText(tw.replacementLive)).toBeTruthy();
    view.unmount();

    server.discard.mockResolvedValueOnce({ ok: false, code: "stale" });
    render(widget(live({ pendingUploadId: "u", pendingAssetId: "b1" })));
    await confirmDiscard(tw.discardNewVersion);
    expect((await screen.findByText(tw.discardStale)).className).toContain("text-admin-red");
  });

  it("отмена бросила исключение — своя фраза, не текст React", async () => {
    server.discard.mockRejectedValueOnce(new Error("Minified React error #441"));
    render(widget(live({ pendingUploadId: "u", pendingAssetId: "b1" })));
    await confirmDiscard(tw.discardNewVersion);
    expect(await screen.findByText(tw.discardFailed)).toBeTruthy();
  });
});
