import { format } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

type Owner = { ctx?: ExtensionContext };
const OWNER_KEY = Symbol.for("pi-console-notify.owner");
const shared = globalThis as typeof globalThis & { [OWNER_KEY]?: object };

// Cached console methods must not retain the session after shutdown.
function wrap(owner: Owner, original: typeof console.log, level: "warning" | "error" | "info") {
	return (...args: unknown[]): void => {
		if (owner.ctx && shared[OWNER_KEY] === owner) {
			try {
				owner.ctx.ui.notify(format(...args), level);
				return;
			} catch {
				// The runtime may already have invalidated the context.
			}
		}
		original.apply(console, args);
	};
}

export default function consoleNotify(pi: ExtensionAPI): void {
	let restore: (() => void) | undefined;

	pi.on("session_start", (_event, ctx) => {
		// Child sessions share the console but must not replace the parent UI sink.
		if (ctx.mode !== "tui" || shared[OWNER_KEY]) return;

		const methods = [
			["warn", "warning"],
			["error", "error"],
			["log", "info"],
			["info", "info"],
			["debug", "info"],
		] as const;

		const owner: Owner = { ctx };
		shared[OWNER_KEY] = owner;
		const restorers = methods.map(([method, level]) => {
			const original = console[method];
			const wrapped = wrap(owner, original, level);
			console[method] = wrapped;
			return () => {
				if (console[method] === wrapped) console[method] = original;
			};
		});
		function release() {
			process.off("uncaughtExceptionMonitor", release);
			delete owner.ctx;
			if (shared[OWNER_KEY] !== owner) return;
			for (const restoreMethod of restorers) restoreMethod();
			delete shared[OWNER_KEY];
		}
		restore = release;
		// Pi prepends its crash handler and exits inside it. The monitor runs
		// first, without changing Node's default uncaught-exception behavior.
		process.once("uncaughtExceptionMonitor", release);
	});

	pi.on("session_shutdown", () => {
		restore?.();
		restore = undefined;
	});
}
