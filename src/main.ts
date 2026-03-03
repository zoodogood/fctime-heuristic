import { exec } from 'child_process';
import * as fs from 'fs';
import { Notice, Plugin, TFile } from 'obsidian';
import { promisify } from 'util';

const execAsync = promisify(exec);

export default class FileTimestampPlugin extends Plugin {
    async onload() {
        // Иконка 1: Анализ (из предыдущего ответа)
        this.addRibbonIcon('calendar-clock', 'Analyze Timestamps (JSON)', async () => {
            const files = this.app.vault.getMarkdownFiles();
            const results: Record<string, string> = {};
            for (const file of files) {
                results[file.path] = await this.getHeuristicTimestamp(file);
            }
            console.log(JSON.stringify(results, null, 2));
            new Notice('Analysis complete. Check console.');
        });

        // Иконка 2: Применение изменений (ctime фронтматтер + системный mtime)
        this.addRibbonIcon('save', 'Apply Timestamps to Files', async () => {
            await this.applyTimestampsToAllFiles();
        });
    }

    async applyTimestampsToAllFiles() {
        const files = this.app.vault.getMarkdownFiles();
        let updatedCount = 0;

        new Notice(`Processing ${files.length} files...`);

        for (const file of files) {
            const rawTs = await this.getHeuristicTimestamp(file);

            if (rawTs !== "0") {
                // Превращаем YYYYMMDDHHmm в Date
                const date = this.parseFCTime(rawTs);

                // 1. Обновляем Frontmatter
                await this.app.fileManager.processFrontMatter(file, (frontmatter) => {
                    frontmatter['ctime'] = this.formatToISO(date);
                });

                // 2. Обновляем системные метаданные (mtime)
                // @ts-ignore
                const fullPath = this.app.vault.adapter.getFullPath(file.path);
                const unixTimestamp = date.getTime() / 1000;

                try {
                    // utimes меняет [atime, mtime]
                    fs.utimesSync(fullPath, unixTimestamp, unixTimestamp);
                } catch (e) {
                    console.error(`Failed to set FS time for ${file.path}`, e);
                }

                updatedCount++;
            }
        }

        new Notice(`Successfully updated ${updatedCount} files.`);
    }

    async getHeuristicTimestamp(file: TFile): Promise<string> {
        // Эвристика 1: Frontmatter timestamp
        const cache = this.app.metadataCache.getFileCache(file);
        const fmTimestamp = cache?.frontmatter?.timestamp;
        if (fmTimestamp) {
            if (/^20(\d{10}|\d{13})(?!\d)/.test(fmTimestamp)) {
                return fmTimestamp.length === 12 ? fmTimestamp : Math.floor(+fmTimestamp / 1_000) + "";
            }

            let ts = Number(fmTimestamp);
            if (!isNaN(ts)) {
                const date = ts < 100000000000 ? new Date(ts * 1000) : new Date(ts);
                return this.formatToFCTime(date);
            }
        }

        // Эвристика 2: Имя файла (12 цифр)
        if (/^20(\d{10}|\d{13})(?!\d)/.test(file.basename)) {
            return file.basename.length === 12 ? file.basename : Math.floor(+file.basename / 1_000) + "";
        }

        // Эвристика 3: Git
        const gitTimestamp = await this.getGitCreationTime(file);
        if (gitTimestamp) {
            return this.formatToFCTime(new Date(gitTimestamp * 1000));
        }

        return "0";
    }

    async getGitCreationTime(file: TFile): Promise<number | null> {
        // @ts-ignore
        const adapter = this.app.vault.adapter;
        if (typeof adapter.getFullPath !== 'function') return null;

        const fullPath = adapter.getFullPath(file.path);
        const vaultPath = adapter.getBasePath();

        try {
            const { stdout } = await execAsync(
                `git -C "${vaultPath}" log --follow --format=%at -- "${fullPath}" | tail -1`
            );
            const ts = parseInt(stdout.trim());
            return isNaN(ts) ? null : ts;
        } catch (e) {
            return null;
        }
    }

    // Вспомогательные функции форматирования
    formatToFCTime(date: Date): string {
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;
    }

    formatToISO(date: Date): string {
        const pad = (n: number) => String(n).padStart(2, '0');
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:00`;
    }

    parseFCTime(ts: string): Date {
        const y = parseInt(ts.substring(0, 4));
        const m = parseInt(ts.substring(4, 6)) - 1;
        const d = parseInt(ts.substring(6, 8));
        const h = parseInt(ts.substring(8, 10));
        const min = parseInt(ts.substring(10, 12));
        return new Date(y, m, d, h, min);
    }
}