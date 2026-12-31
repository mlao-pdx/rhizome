import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import type { App } from 'obsidian';
import { LOG_FILE_HEADER } from '../../src/adapters/logger-format';
import {
	ObsidianLoggerAdapter,
	SEGMENT_CAP_BYTES,
} from '../../src/adapters/obsidian-logger-adapter';
import { noticeMessages } from '../support/mock-obsidian-app';
import { createInMemoryDataAdapter, type InMemoryDataAdapter } from '../support/mock-vault-adapter';

const TEST_PLUGIN_NAME = 'Rhizome';
const LOGS_FOLDER = 'Rhizome/logs';

function createApp(adapter: InMemoryDataAdapter): App {
	return {
		vault: {
			adapter,
			getAbstractFileByPath: () => null,
		},
		workspace: {
			getLeavesOfType: () => [],
			revealLeaf: async () => {},
		},
	} as unknown as App;
}

describe('ObsidianLoggerAdapter', () => {
	beforeEach(() => {
		noticeMessages.length = 0;
	});

	it('derives systemRootPath as Rhizome and logsFolderPath as Rhizome/logs', () => {
		const adapter = createInMemoryDataAdapter();
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({ loggingEnabled: false }),
			TEST_PLUGIN_NAME,
			0,
		);
		expect(logger.systemRootPath).toBe('Rhizome');
		expect(logger.logsFolderPath).toBe(LOGS_FOLDER);
	});

	it('touches no vault I/O while logging is disabled', async () => {
		const adapter = createInMemoryDataAdapter();
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({ loggingEnabled: false }),
			TEST_PLUGIN_NAME,
			0,
		);

		logger.log('error', 'should not write', { source: 'test' });
		await logger.flush();

		expect(adapter.files.size).toBe(0);
		expect(adapter.dirs.size).toBe(0);
	});

	it('writes debug, warn, and error entries whenever logging is enabled and ignores unrecognized levels', async () => {
		const adapter = createInMemoryDataAdapter();
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({ loggingEnabled: true }),
			TEST_PLUGIN_NAME,
			0,
		);

		logger.log('info' as never, 'ignored invalid level', { source: 'test' });
		await logger.flush();
		expect(adapter.files.size).toBe(0);

		logger.log('debug', 'debug entry', { source: 'test' });
		logger.log('warn', 'warn entry', { source: 'test' });
		logger.log('error', 'error entry', { source: 'test' });
		await logger.flush();

		const logPath = logger.currentLogPath!;
		const content = adapter.files.get(logPath) ?? '';
		expect(content).toContain('| DEBUG | test |');
		expect(content).toContain('| WARN | test |');
		expect(content).toContain('| ERROR | test |');
	});

	it('recordLoggingStateChange writes on/off lifecycle entries immediately, avoids recreating a cleared logs folder on turn-off, and surfaces write errors', async () => {
		const adapter = createInMemoryDataAdapter();
		let enabled = false;
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({ loggingEnabled: enabled }),
			TEST_PLUGIN_NAME,
			0,
		);

		// No-op while disabled
		await logger.ensureLogsDirectory();
		expect(adapter.dirs.size).toBe(0);

		// Turning logging ON immediately creates Rhizome/logs/<epoch>.md with a turned-on entry
		enabled = true;
		await logger.recordLoggingStateChange(true);
		expect(adapter.dirs.has('Rhizome')).toBe(true);
		expect(adapter.dirs.has(LOGS_FOLDER)).toBe(true);
		const logPath = logger.currentLogPath!;
		expect(logPath).toMatch(/^Rhizome\/logs\/\d+\.md$/);
		expect(adapter.files.get(logPath)).toContain(
			'| DEBUG | lifecycle |  |  | Diagnostic logging turned on |\n',
		);

		// recordUserMarker writes a verbatim user.note entry immediately without redacting ‼️...‼️ spans
		await logger.recordUserMarker('  About to rename ‼️SecretFolder‼️ | test  ');
		expect(adapter.files.get(logPath)).toContain(
			'| DEBUG | user.note |  |  | About to rename ‼️SecretFolder‼️ \\| test |\n',
		);
		// Subsequent flushes to an active segment stat once without redundant adapter.exists round-trips
		const existsSpy = vi.spyOn(adapter, 'exists');
		const statSpy = vi.spyOn(adapter, 'stat');
		logger.log('debug', 'follow-up entry', { source: 'test' });
		await logger.flush();
		expect(existsSpy).not.toHaveBeenCalled();
		expect(statSpy).toHaveBeenCalledTimes(1);
		existsSpy.mockRestore();
		statSpy.mockRestore();
		// Blank marker text is ignored
		const sizeBeforeBlank = adapter.files.get(logPath)?.length;
		await logger.recordUserMarker('   ');
		expect(adapter.files.get(logPath)?.length).toBe(sizeBeforeBlank);

		// Turning logging OFF appends a turned-off entry into the active segment
		enabled = false;
		await logger.recordLoggingStateChange(false);
		expect(adapter.files.get(logPath)).toContain(
			'| DEBUG | lifecycle |  |  | Diagnostic logging turned off |\n',
		);

		// If the user cleared logs (removing Rhizome/logs) before turning logging OFF, disk stays clean
		await logger.clearLogs();
		expect(adapter.dirs.has(LOGS_FOLDER)).toBe(false);
		expect(adapter.files.size).toBe(0);
		await logger.recordLoggingStateChange(false);
		expect(adapter.dirs.has(LOGS_FOLDER)).toBe(false);
		expect(adapter.files.size).toBe(0);

		// Surfaces disk write failures to console.error instead of swallowing silently
		enabled = true;
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			vi.spyOn(adapter, 'write').mockRejectedValueOnce(new Error('ENOSPC'));
			logger.log('error', 'boom', { source: 'test' });
			await logger.flush();
			expect(errSpy).toHaveBeenCalledWith(
				'[Rhizome] Failed to write diagnostic log segment:',
				expect.any(Error),
			);
		} finally {
			errSpy.mockRestore();
		}
	});

	it('writes a frontmatter-free 6-column redacted Markdown table file under Rhizome/logs/<epoch>.md', async () => {
		const adapter = createInMemoryDataAdapter();
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({
				loggingEnabled: true,
			}),
			TEST_PLUGIN_NAME,
			0,
		);

		logger.log('debug', 'Compiled ‼️query1‼️', {
			source: 'query.compile',
			durationMs: 7,
			count: 1,
		});
		await logger.flush();

		expect(adapter.dirs.has('Rhizome')).toBe(true);
		expect(adapter.dirs.has(LOGS_FOLDER)).toBe(true);
		const logPath = logger.currentLogPath;
		expect(logPath).toMatch(/^Rhizome\/logs\/\d+\.md$/);

		const content = adapter.files.get(logPath!) ?? '';
		expect(content.startsWith(LOG_FILE_HEADER)).toBe(true);
		expect(content).toContain('| DEBUG | query.compile | 7 ms | 1 | Compiled xxxxx9 |\n');
		expect(content).not.toContain('query1');
		expect(content).not.toContain('‼️');
	});

	it('coalesces debounced log calls into a single segment write', async () => {
		const adapter = createInMemoryDataAdapter();
		const writeSpy = vi.spyOn(adapter, 'write');
		const appendSpy = vi.spyOn(adapter, 'append');
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({
				loggingEnabled: true,
			}),
			TEST_PLUGIN_NAME,
			25,
		);

		logger.log('debug', 'line 1', { source: 'test' });
		logger.log('debug', 'line 2', { source: 'test' });
		expect(adapter.files.size).toBe(0);

		await vi.waitFor(() => {
			expect(adapter.files.size).toBe(1);
		});
		expect(writeSpy).toHaveBeenCalledTimes(1);
		expect(appendSpy).not.toHaveBeenCalled();
		const logPath = logger.currentLogPath!;
		const content = adapter.files.get(logPath) ?? '';
		expect(content).toContain('line 1');
		expect(content).toContain('line 2');
	});

	it('segments into a new <epoch>.md file when the active file would exceed 512 KB', async () => {
		const adapter = createInMemoryDataAdapter();
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({
				loggingEnabled: true,
			}),
			TEST_PLUGIN_NAME,
			0,
		);

		logger.log('debug', 'x'.repeat(420 * 1024), { source: 'test' });
		await logger.flush();

		const firstPath = logger.currentLogPath!;
		const firstLength = adapter.files.get(firstPath)?.length ?? 0;
		expect(firstLength).toBeGreaterThan(400 * 1024);
		expect(firstLength).toBeLessThanOrEqual(SEGMENT_CAP_BYTES);

		logger.log('debug', `second segment line ${'y'.repeat(120 * 1024)}`, { source: 'test' });
		await logger.flush();

		const secondPath = logger.currentLogPath!;
		expect(secondPath).not.toBe(firstPath);
		expect(adapter.files.get(firstPath)?.length).toBe(firstLength);
		const secondContent = adapter.files.get(secondPath) ?? '';
		expect(secondContent.startsWith(LOG_FILE_HEADER)).toBe(true);
		expect(secondContent).toContain('second segment line');
	});

	it('seals the active segment and rolls over to a new <epoch>.md file if the active file is modified externally', async () => {
		const adapter = createInMemoryDataAdapter();
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({
				loggingEnabled: true,
			}),
			TEST_PLUGIN_NAME,
			0,
		);

		logger.log('debug', 'First entry ‼️secret1‼️', { source: 'test' });
		await logger.flush();

		const firstPath = logger.currentLogPath!;
		const originalContent = adapter.files.get(firstPath) ?? '';
		const editedByUser = `${originalContent}\n<!-- user note -->\n`;
		adapter.files.set(firstPath, editedByUser);

		logger.log('debug', 'Second entry ‼️secret2‼️', { source: 'test' });
		await logger.flush();

		const secondPath = logger.currentLogPath!;
		expect(secondPath).not.toBe(firstPath);
		expect(adapter.files.get(firstPath)).toBe(editedByUser);
		expect(adapter.files.get(firstPath)).not.toContain('secret');

		const secondContent = adapter.files.get(secondPath) ?? '';
		expect(secondContent.startsWith(LOG_FILE_HEADER)).toBe(true);
		expect(secondContent).toContain('Second entry xxxxxx9');
		expect(secondContent).not.toContain('secret2');
	});

	it('clearLogs deletes <epoch>.md segment files, preserves non-segment files when present, and removes logsFolderPath when empty', async () => {
		const adapter = createInMemoryDataAdapter();
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({
				loggingEnabled: true,
			}),
			TEST_PLUGIN_NAME,
			0,
		);

		logger.log('debug', 'entry 1', { source: 'test' });
		await logger.flush();
		const firstPath = logger.currentLogPath!;
		adapter.files.set(`${LOGS_FOLDER}/1700000000000.md`, 'old segment');
		adapter.files.set(`${LOGS_FOLDER}/user-note.md`, 'keep me');

		await logger.clearLogs();

		expect(adapter.files.has(firstPath)).toBe(false);
		expect(adapter.files.has(`${LOGS_FOLDER}/1700000000000.md`)).toBe(false);
		expect(adapter.files.get(`${LOGS_FOLDER}/user-note.md`)).toBe('keep me');
		expect(adapter.dirs.has(LOGS_FOLDER)).toBe(true);
		expect(logger.currentLogPath).toBeUndefined();

		// Once non-segment files are absent, clearLogs removes the empty logs subfolder too
		adapter.files.delete(`${LOGS_FOLDER}/user-note.md`);
		logger.log('debug', 'entry 2', { source: 'test' });
		await logger.flush();
		expect(adapter.dirs.has(LOGS_FOLDER)).toBe(true);

		await logger.clearLogs();
		expect(adapter.dirs.has(LOGS_FOLDER)).toBe(false);
		expect(adapter.dirs.has('Rhizome')).toBe(true);
	});

	it('tracks custom rhizomeFolder live and rolls active segments when rhizomeFolder changes', async () => {
		const adapter = createInMemoryDataAdapter();
		let currentRoot = '◊Rhizome';
		const logger = new ObsidianLoggerAdapter(
			createApp(adapter),
			() => ({
				rhizomeFolder: currentRoot,
				loggingEnabled: true,
			}),
			TEST_PLUGIN_NAME,
			0,
		);

		logger.log('debug', 'initial root entry', { source: 'test' });
		await logger.flush();
		const initialSegment = logger.currentLogPath!;
		expect(initialSegment).toMatch(/^◊Rhizome\/logs\/\d+\.md$/);

		currentRoot = 'System/Rhizome';
		expect(logger.systemRootPath).toBe('System/Rhizome');
		expect(logger.logsFolderPath).toBe('System/Rhizome/logs');

		logger.log('debug', 'relocated root entry', { source: 'test' });
		await logger.flush();
		const nextSegment = logger.currentLogPath!;
		expect(nextSegment).toMatch(/^System\/Rhizome\/logs\/\d+\.md$/);
		expect(adapter.dirs.has('System')).toBe(true);
		expect(adapter.dirs.has('System/Rhizome')).toBe(true);
		expect(adapter.dirs.has('System/Rhizome/logs')).toBe(true);
	});

	describe('revealLogFolder', () => {
		const mockFolder = { path: LOGS_FOLDER };

		it('shows a Notice when the log folder does not exist yet', async () => {
			const adapter = createInMemoryDataAdapter();
			const logger = new ObsidianLoggerAdapter(
				createApp(adapter),
				() => ({ loggingEnabled: true }),
				TEST_PLUGIN_NAME,
				0,
			);

			await logger.revealLogFolder();

			expect(noticeMessages).toEqual([
				'No log folder yet — enable logging in settings and trigger an action first.',
			]);
		});

		it('prefers Notebook Navigator over core Files when both are available', async () => {
			const adapter = createInMemoryDataAdapter();
			const callOrder: string[] = [];
			const revealInFolder = vi.fn(() => {
				callOrder.push('files');
			});
			const leaf = { view: { revealInFolder } };
			const navigateToFolder = vi.fn(async () => {
				callOrder.push('notebook-navigator');
				return true;
			});
			const app = {
				vault: {
					adapter,
					getAbstractFileByPath: () => mockFolder,
				},
				workspace: {
					getLeavesOfType: () => [leaf],
					revealLeaf: async () => {},
				},
				plugins: {
					plugins: {
						'notebook-navigator': {
							api: {
								navigation: {
									navigateToFolder,
								},
							},
						},
					},
				},
			} as unknown as App;
			const logger = new ObsidianLoggerAdapter(
				app,
				() => ({ loggingEnabled: true }),
				TEST_PLUGIN_NAME,
				0,
			);

			await logger.revealLogFolder();

			expect(callOrder).toEqual(['notebook-navigator']);
			expect(revealInFolder).not.toHaveBeenCalled();
			expect(noticeMessages).toEqual([]);
		});

		it('falls back to core Files when Notebook Navigator is unavailable or returns false', async () => {
			const adapter = createInMemoryDataAdapter();
			const revealInFolder = vi.fn();
			const leaf = { view: { revealInFolder } };
			const revealLeaf = vi.fn(async () => {});
			const navigateToFolder = vi.fn(async () => false);
			const app = {
				vault: {
					adapter,
					getAbstractFileByPath: () => mockFolder,
				},
				workspace: {
					getLeavesOfType: () => [leaf],
					revealLeaf,
				},
				plugins: {
					plugins: {
						'notebook-navigator': {
							api: {
								navigation: {
									navigateToFolder,
								},
							},
						},
					},
				},
			} as unknown as App;
			const logger = new ObsidianLoggerAdapter(
				app,
				() => ({ loggingEnabled: true }),
				TEST_PLUGIN_NAME,
				0,
			);

			await logger.revealLogFolder();

			expect(navigateToFolder).toHaveBeenCalledWith(mockFolder);
			expect(revealLeaf).toHaveBeenCalledWith(leaf);
			expect(revealInFolder).toHaveBeenCalledWith(mockFolder);
			expect(noticeMessages).toEqual([]);
		});

		it('shows the fallback path Notice when neither Notebook Navigator nor Files can reveal the folder', async () => {
			const adapter = createInMemoryDataAdapter();
			const app = {
				vault: {
					adapter,
					getAbstractFileByPath: () => mockFolder,
				},
				workspace: {
					getLeavesOfType: () => [],
					revealLeaf: async () => {},
				},
			} as unknown as App;
			const logger = new ObsidianLoggerAdapter(
				app,
				() => ({ loggingEnabled: true }),
				TEST_PLUGIN_NAME,
				0,
			);

			await logger.revealLogFolder();

			expect(noticeMessages).toEqual([`Log folder: ${LOGS_FOLDER}`]);
		});
	});

	it('dispose() cancels pending flushTimer, flushes buffered rows onto writeQueue, and suppresses post-dispose log() calls', async () => {
		vi.useFakeTimers();
		try {
			const adapter = createInMemoryDataAdapter();
			const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout');
			const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
			const logger = new ObsidianLoggerAdapter(
				createApp(adapter),
				() => ({ loggingEnabled: true }),
				TEST_PLUGIN_NAME,
				500,
			);

			logger.log('debug', 'buffered before unload', { source: 'lifecycle' });
			expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
			expect(adapter.files.size).toBe(0);

			// Dispose before 500 ms timer fires -> cancels timer, flushes buffered entry, marks disposed
			await logger.dispose();
			expect(logger.isDisposed).toBe(true);
			expect(clearTimeoutSpy).toHaveBeenCalledTimes(1);

			const logPath = logger.currentLogPath!;
			expect(adapter.files.get(logPath)).toContain('buffered before unload');

			// Subsequent log(), ensureLogsDirectory(), recordLoggingStateChange(), and dispose() are no-ops
			setTimeoutSpy.mockClear();
			logger.log('error', 'dropped after dispose', { source: 'lifecycle' });
			await logger.ensureLogsDirectory();
			await logger.recordLoggingStateChange(false);
			await logger.dispose();
			await vi.advanceTimersByTimeAsync(1_000);

			expect(setTimeoutSpy).not.toHaveBeenCalled();
			expect(adapter.files.get(logPath)).not.toContain('dropped after dispose');
		} finally {
			vi.restoreAllMocks();
			vi.useRealTimers();
		}
	});
});
