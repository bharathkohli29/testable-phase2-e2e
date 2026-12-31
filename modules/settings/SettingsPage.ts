import { Page } from '@playwright/test';
import { obj } from '../../core/keywords/obj';
import { InputConfig } from '../../core/types';
import { open } from '../flow/ui';

/**
 * The Settings dialog (opened from the gear icon at the bottom of the left rail): 4 tabs - Account and plan, Connections,
 * Project, Automation. Verified live on dev-app.testable.cloud 17 Dec 2026 (see input/testable-dev-input.xlsx, sheet "Settings",
 * and Dev Notes). Nothing here saves or changes a setting.
 */
export class SettingsPage {
  constructor(public page: Page, public input: InputConfig) {}

  get dialog() { return obj(this.page, 'settings.dialog.item').first(); }
  get tabAccount() { return obj(this.page, 'settings.tab.account-and-plan').first(); }
  get tabConnections() { return obj(this.page, 'settings.tab.connections').first(); }
  get tabProject() { return obj(this.page, 'settings.tab.project').first(); }
  get tabAutomation() { return obj(this.page, 'settings.tab.automation').first(); }

  /** Opens the signed-in app and the Settings dialog, waiting for it to appear. */
  async openDialog(): Promise<void> {
    await open(this.page, this.input, '/execution-assistant');
    const gear = obj(this.page, 'shell.dev.button.settings').first();
    await gear.click();
    await this.dialog.waitFor({ state: 'visible', timeout: 20_000 });
  }

  async close(): Promise<void> {
    const close = obj(this.page, 'settings.button.close').first();
    if (await close.isVisible().catch(() => false)) await close.click();
    else await this.page.keyboard.press('Escape').catch(() => undefined);
  }
}
