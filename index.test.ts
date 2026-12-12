import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { format } from "node:util";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import consoleNotify from "./index.ts";

function session(mode: ExtensionContext["mode"] = "tui") {
	const handlers = new Map<string, Function>();
	const notices: { message: string; type: string }[] = [];
	const ui = { notify: (message: string, type: string) => notices.push({ message, type }) };
	consoleNotify({
		on: (event: string, handler: Function) => handlers.set(event, handler),
	} as unknown as ExtensionAPI);
	return {
		notices,
		start: (getUI = () => ui) => handlers.get("session_start")!({}, {
			mode,
			get ui() { return getUI(); },
		}),
		stop: () => handlers.get("session_shutdown")!({}),
	};
}

test("routes console warnings and errors with Node formatting", () => {
	const parent = session();
	const originalWarn = console.warn;
	const originalError = console.error;
	parent.start();
	try {
		console.warn("Duplicate %s (%d)", "pi-chrome", 2);
		const error = new Error("Failed");
		console.error(error, { extension: "example" });
		assert.deepEqual(parent.notices, [
			{ message: "Duplicate pi-chrome (2)", type: "warning" },
			{ message: format(error, { extension: "example" }), type: "error" },
		]);
	} finally {
		parent.stop();
	}
	assert.equal(console.warn, originalWarn);
	assert.equal(console.error, originalError);
});

test("routes log, info and debug messages and restores each method", () => {
	const parent = session();
	const methods = ["log", "info", "debug"] as const;
	const originals = methods.map((method) => console[method]);
	parent.start();
	try {
		for (const method of methods) console[method]("Message %s", method);
		assert.deepEqual(parent.notices, methods.map((method) => ({
			message: `Message ${method}`,
			type: "info",
		})));
	} finally {
		parent.stop();
	}
	methods.forEach((method, index) => assert.equal(console[method], originals[index]));
});

test("child initialization and shutdown retain the parent sink", () => {
	const parent = session();
	parent.start();
	try {
		const warn = console.warn;
		console.warn("pi-chrome already loaded; skipping duplicate");
		const child = session();
		child.start();
		child.stop();
		parent.start();
		assert.equal(console.warn, warn);
		console.error("Child error");
		assert.equal(parent.notices.length, 2);
		assert.equal(child.notices.length, 0);
	} finally {
		parent.stop();
	}
});

test("reload routes to the new session without stacking wrappers", () => {
	const old = session();
	const originalWarn = console.warn;
	old.start();
	old.stop();
	const current = session();
	current.start();
	try {
		old.stop();
		console.warn("After reload");
		assert.equal(old.notices.length, 0);
		assert.equal(current.notices.length, 1);
	} finally {
		current.stop();
	}
	assert.equal(console.warn, originalWarn);
});

test("cached methods bypass the old context after shutdown, even on a new start", () => {
	const parent = session();
	const original = console.warn;
	const calls: unknown[][] = [];
	let accesses = 0;
	console.warn = (...args) => { calls.push(args); };
	try {
		parent.start(() => { accesses++; throw new Error("stale context"); });
		const cached = console.warn;
		parent.stop();
		cached("after %s", "shutdown");
		parent.start();
		cached("after %s", "restart");
		console.warn("current");
		assert.equal(accesses, 0);
		assert.deepEqual(calls, [["after %s", "shutdown"], ["after %s", "restart"]]);
		assert.deepEqual(parent.notices, [{ message: "current", type: "warning" }]);
	} finally {
		parent.stop();
		console.warn = original;
	}
});

test("a context invalidated before cleanup falls back to the original console", () => {
	const parent = session();
	const original = console.error;
	const calls: unknown[][] = [];
	console.error = (...args) => { calls.push(args); };
	try {
		parent.start(() => { throw new Error("stale context"); });
		console.error("failure %d", 42);
		assert.deepEqual(calls, [["failure %d", 42]]);
	} finally {
		parent.stop();
		console.error = original;
	}
});

test("only the TUI owner monitors crashes and removes its listener on shutdown", () => {
	const parent = session();
	const child = session();
	const event = "uncaughtExceptionMonitor";
	const before = process.listeners(event);
	const fatal = process.listeners("uncaughtException");
	parent.start();
	try {
		parent.start();
		child.start();
		child.stop();
		assert.equal(process.listenerCount(event), before.length + 1);
		assert.deepEqual(process.listeners("uncaughtException"), fatal);
	} finally {
		parent.stop();
	}
	assert.deepEqual(process.listeners(event), before);
});

test("an uncaught exception reaches stderr before Pi's crash handler exits", () => {
	const entry = new URL("./index.ts", import.meta.url);
	const child = spawnSync(process.execPath, ["--input-type=module", "--eval", `
		import consoleNotify from ${JSON.stringify(entry.href)};
		const handlers = {};
		consoleNotify({ on(event, handler) { handlers[event] = handler; } });
		let stopped = false;
		handlers.session_start({}, { mode: "tui", ui: { notify() {
			if (stopped) process.stderr.write("stopped renderer\\n");
		} } });
		const cached = console.error;
		process.prependListener("uncaughtException", error => {
			stopped = true;
			console.error("exiting due to uncaughtException:");
			console.error(error);
			cached("crash report: %s", "example");
			process.exit(1);
		});
		setImmediate(() => { throw new Error("synthetic failure"); });
	`], { encoding: "utf8", timeout: 5000 });
	assert.ifError(child.error);
	assert.equal(child.status, 1);
	assert.doesNotMatch(child.stderr, /stopped renderer/);
	assert.match(child.stderr, /exiting due to uncaughtException:\nError: synthetic failure/);
	assert.match(child.stderr, /crash report: example/);
});

test("leaves RPC, JSON and print consoles unchanged", () => {
	for (const mode of ["rpc", "json", "print"] as const) {
		const other = session(mode);
		const methods = ["warn", "error", "log", "info", "debug"] as const;
		const originals = methods.map((method) => console[method]);
		other.start();
		methods.forEach((method, index) => assert.equal(console[method], originals[index]));
		other.stop();
		methods.forEach((method, index) => assert.equal(console[method], originals[index]));
		assert.equal(other.notices.length, 0);
	}
});

test("shutdown does not overwrite a later console replacement", () => {
	const originalWarn = console.warn;
	const parent = session();
	parent.start();
	const later = () => {};
	try {
		console.warn = later;
		parent.stop();
		assert.equal(console.warn, later);
	} finally {
		parent.stop();
		console.warn = originalWarn;
	}
});
