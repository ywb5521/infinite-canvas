export type EmbedSession = {
    token: string;
    userId?: number;
    theme?: "light" | "dark";
};

/**
 * 读取 sub2api 自定义菜单页面传入的登录信息。
 * token 读完立即从地址栏移除，避免被后续请求的 Referer 或页面记录带出。
 */
export function readEmbedSession(): EmbedSession | null {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get("ui_mode") !== "embedded") return null;
    const token = params.get("token")?.trim();
    if (!token) return null;
    const userId = Number(params.get("user_id")) || undefined;
    const themeParam = params.get("theme");
    const theme = themeParam === "light" || themeParam === "dark" ? themeParam : undefined;
    ["ui_mode", "token", "user_id", "theme", "lang", "src_host", "src_url"].forEach((key) => params.delete(key));
    window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}${window.location.hash}`);
    return { token, userId, theme };
}
