import { HttpApiClient } from "../api/HttpApiClient";
import { TauriSyncAdapter } from "../sync/TauriSyncAdapter";
import { TauriScannerAdapter } from "../scanner/TauriScannerAdapter";
import { TauriPrinterAdapter } from "../printer/TauriPrinterAdapter";
import { TauriWatcherAdapter } from "../watcher/TauriWatcherAdapter";
import type { IAuthRepository } from "../../domain/repositories/IAuthRepository";
import type { StoredUser } from "../../domain/entities/User";
import { useAuthStore } from "../../interfaces/stores/authStore";
import { useAppConfigStore } from "../../interfaces/stores/configStore";

const authRepo: IAuthRepository = {
  getToken: () => useAuthStore.getState().token,
  getUser: () => useAuthStore.getState().user,
  setSession: (token: string, user: StoredUser) => useAuthStore.getState().login(token, user),
  setUser: (user: StoredUser) => useAuthStore.getState().setUser(user),
  clearSession: () => useAuthStore.getState().logout(),
};

const getBaseUrl = () => useAppConfigStore.getState().apiBaseUrl;

export const sync = new TauriSyncAdapter(getBaseUrl);
export const api = new HttpApiClient(authRepo, getBaseUrl, sync);
export { offlineCache } from "../storage/OfflineCache";
export const scanner = new TauriScannerAdapter();
export const printer = new TauriPrinterAdapter();
export const watcher = new TauriWatcherAdapter();
