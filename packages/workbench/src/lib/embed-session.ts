import { toast } from "sonner";
import type { ChannelModel } from "@infinite-canvas/shared/channels";
import { workbenchMessageOptions } from "@workbench/components/ui/sonner";
import { guessCapability } from "@workbench/lib/model-utils";
import { createModelChannel, createModelGroup, encodeGroupModel, updateChannels, useConfigStore } from "@workbench/stores/use-config-store";
import { useThemeStore } from "@workbench/stores/use-theme-store";
import type { EmbedSession } from "./embed-params";

const EMBED_CHANNEL_ID = "sub2api";
const EMBED_GROUP_ID = "sub2api-auto";
const EMBED_CHANNEL_NAME = "Sub2API";
const EMBED_KEY_NAME = "无限画布";
const EMBED_PROXY_PATH = "/sub2api";

type Sub2APIKey = {
    id: number;
    key: string;
    name: string;
    status: string;
    group_id: number | null;
    group?: { id?: number; allow_image_generation?: boolean };
};

type Sub2APIGroup = { id: number; name: string; allow_image_generation?: boolean };

type PanelResponse<T> = { code?: number; message?: string; data?: T };

async function panelRequest<T>(url: string, token: string, init?: RequestInit): Promise<T> {
    const response = await fetch(url, {
        ...init,
        headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
            ...init?.headers,
        },
        credentials: "omit",
        cache: "no-store",
    });
    if (response.status === 401) throw new Error("登录状态已失效，请刷新 sub2api 页面后重试");
    const payload = await response.json().catch(() => null) as PanelResponse<T> | null;
    if (!response.ok) throw new Error(payload?.message || `请求失败（${response.status}）`);
    if (!payload || payload.code !== 0) throw new Error(payload?.message || "sub2api 返回了异常结果");
    return payload.data as T;
}

async function loadModelIDs(url: string, key: string): Promise<string[]> {
    const response = await fetch(url, {
        headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
        credentials: "omit",
        cache: "no-store",
    });
    if (!response.ok) throw new Error(`模型列表获取失败（${response.status}）`);
    const payload = await response.json().catch(() => null) as { data?: { id?: string }[] } | null;
    return (payload?.data ?? []).map((item) => item.id).filter((id): id is string => Boolean(id));
}

async function createEmbeddedKey(baseUrl: string, token: string, groupID?: number): Promise<string> {
    const created = await panelRequest<Sub2APIKey>(`${baseUrl}/api/v1/keys`, token, {
        method: "POST",
        body: JSON.stringify({ name: EMBED_KEY_NAME, ...(groupID ? { group_id: groupID } : {}) }),
    });
    if (!created?.key) throw new Error("未能创建自动连接所需的 API Key");
    return created.key;
}

async function pickKeyByModels(baseUrl: string, candidates: Sub2APIKey[]): Promise<{ apiKey: string; models: ChannelModel[] } | null> {
    let fallback: { apiKey: string; models: ChannelModel[] } | null = null;
    for (const candidate of candidates.slice(0, 8)) {
        const ids = await loadModelIDs(`${baseUrl}/v1/models`, candidate.key).catch(() => null);
        // 带 IP 白名单或不支持模型列表的 Key 直接跳过，继续尝试下一个。
        if (!ids) continue;
        const models = buildAutoModels(ids);
        if (models.some((model) => model.capability === "image")) return { apiKey: candidate.key, models };
        fallback ??= { apiKey: candidate.key, models };
    }
    return fallback;
}

async function resolveKeyAndModels(baseUrl: string, token: string): Promise<{ apiKey: string; models: ChannelModel[] }> {
    const list = await panelRequest<{ items?: Sub2APIKey[] } | Sub2APIKey[]>(`${baseUrl}/api/v1/keys?page=1&page_size=100`, token);
    const items = Array.isArray(list) ? list : list.items ?? [];
    const active = items.filter((item) => item.status === "active" && item.key);
    // 优先复用已有 Key，且其分组明确允许生图。
    const imageEnabledKeys = active.filter((item) => item.group?.allow_image_generation === true);
    if (imageEnabledKeys.length) {
        const picked = await pickKeyByModels(baseUrl, imageEnabledKeys);
        if (picked?.models.some((model) => model.capability === "image")) return picked;
    }
    const groups = await panelRequest<Sub2APIGroup[]>(`${baseUrl}/api/v1/groups/available`, token).catch(() => []);
    const imageGroup = Array.isArray(groups) ? groups.find((item) => item.allow_image_generation === true) : undefined;
    if (imageGroup) {
        // 用户有可用生图分组但没有对应 Key 时，自动创建一把专用 Key。
        const existing = active.find((item) => item.group_id === imageGroup.id && item.key)
            ?? active.find((item) => item.name === EMBED_KEY_NAME && item.key);
        const apiKey = existing?.key ?? await createEmbeddedKey(baseUrl, token, imageGroup.id);
        const ids = await loadModelIDs(`${baseUrl}/v1/models`, apiKey).catch(() => []);
        return { apiKey, models: buildAutoModels(ids) };
    }
    // 没有可生图分组时，只复用已知 Key；不能自动建到普通分组里制造一个没有生图能力的渠道。
    const picked = await pickKeyByModels(baseUrl, active);
    if (picked?.models.some((model) => model.capability === "image")) return picked;
    throw new Error("当前账号没有可用的生图分组，请联系管理员开通。");
}

const IMAGE_PRIORITY = [/^gpt-image-2$/i, /gpt-image-2\./i, /gpt-image-1\.5/i, /gpt-image-1/i, /nano[-_ ]?banana/i, /seedream/i, /flux/i, /imagen/i, /dall-?e/i];
const TEXT_PRIORITY = [/gpt-5\.4-mini/i, /gpt-5\.4/i, /gpt-5\.6/i, /gpt-6/i, /gpt-5/i, /gpt-4o-mini/i, /claude.*(?:sonnet|haiku)/i, /gemini.*flash/i, /deepseek-chat/i, /glm-4/i];

function priorityIndex(name: string, priorities: RegExp[]) {
    const index = priorities.findIndex((pattern) => pattern.test(name));
    return index < 0 ? priorities.length : index;
}

function pickTextModel(ids: string[]) {
    const candidates = ids.filter((id) => {
        if (guessCapability(id) !== "text") return false;
        return !/embed|rerank|moderation|whisper|tts|transcri|audio|video/i.test(id);
    });
    return candidates.sort((a, b) => priorityIndex(a, TEXT_PRIORITY) - priorityIndex(b, TEXT_PRIORITY))[0];
}

function buildAutoModels(ids: string[]): ChannelModel[] {
    const images = ids
        .filter((id) => guessCapability(id) === "image" && !/embed|rerank/i.test(id))
        .sort((a, b) => priorityIndex(a, IMAGE_PRIORITY) - priorityIndex(b, IMAGE_PRIORITY))
        .slice(0, 12)
        // sub2api 对外是 OpenAI 兼容接口，图片模型统一走 OpenAI 图片脚本。
        .map((name) => ({ name, capability: "image" as const, scriptId: "sub2api-image" }));
    const text = pickTextModel(ids);
    return [...images, ...(text ? [{ name: text, capability: "text" as const, scriptId: "openai-text" }] : [])];
}

export async function applyEmbedSession(session: EmbedSession | null) {
    if (!session) return;
    if (session.theme) useThemeStore.getState().setTheme(session.theme);
    const baseUrl = `${window.location.origin}${EMBED_PROXY_PATH}`;
    try {
        const channels = useConfigStore.getState().config.channels;
        const existing = channels.find((channel) => channel.id === EMBED_CHANNEL_ID)
            ?? channels.find((channel) => channel.name === EMBED_CHANNEL_NAME && channel.baseUrl.replace(/\/+$/, "") === baseUrl);
        const previousGroup = existing?.groups.find((group) => group.id === EMBED_GROUP_ID) ?? existing?.groups[0];
        let resolved: { apiKey: string; models: ChannelModel[] } | null = null;
        // 已有渠道 Key 能取到生图模型时直接复用，避免每次进入都新建 Key 或覆盖成空模型。
        if (previousGroup?.apiKey) {
            const ids = await loadModelIDs(`${baseUrl}/v1/models`, previousGroup.apiKey).catch(() => []);
            const models = buildAutoModels(ids);
            if (models.some((model) => model.capability === "image")) resolved = { apiKey: previousGroup.apiKey, models };
        }
        resolved ??= await resolveKeyAndModels(baseUrl, session.token);
        let { apiKey, models } = resolved;
        if (!models.some((model) => model.capability === "image") && previousGroup?.apiKey && previousGroup.models?.length) {
            apiKey = previousGroup.apiKey;
            models = previousGroup.models;
        }
        if (!models.some((model) => model.capability === "image")) {
            throw new Error(`${EMBED_CHANNEL_NAME} 未返回生图模型，请确认账号已加入生图分组（如 GPT-生图0.05一张）`);
        }
        const previousModels = new Map((previousGroup?.models ?? []).map((model) => [model.name, model]));
        const seeded = models.map((model) => {
            const previous = previousModels.get(model.name);
            return previous ? { ...model, scriptId: model.scriptId, agentSettings: previous.agentSettings } : model;
        });
        const group = createModelGroup({
            id: previousGroup?.id ?? EMBED_GROUP_ID,
            name: previousGroup?.name ?? "自动分组",
            apiKey,
            models: seeded.length ? seeded : previousGroup?.models ?? [],
        });
        const groups = existing ? existing.groups.map((item) => item.id === group.id ? group : item) : [group];
        if (existing && !existing.groups.some((item) => item.id === group.id)) groups.unshift(group);
        const channel = createModelChannel({
            id: existing?.id ?? EMBED_CHANNEL_ID,
            name: existing?.name ?? EMBED_CHANNEL_NAME,
            baseUrl,
            groups,
        });
        await updateChannels(existing ? channels.map((item) => item.id === channel.id ? channel : item) : [...channels, channel]);
        const imageModel = models.find((model) => model.capability === "image")?.name;
        const textModel = models.find((model) => model.capability === "text")?.name;
        if (imageModel || textModel) {
            useConfigStore.setState((state) => ({
                config: {
                    ...state.config,
                    ...(imageModel ? { imageModel: encodeGroupModel(group.id, imageModel) } : {}),
                    ...(textModel ? { textModel: encodeGroupModel(group.id, textModel) } : {}),
                },
            }));
        }
        useConfigStore.setState({ embedded: true, embedUserID: session.userId ?? null });
    } catch (error) {
        const message = error instanceof Error && error.message ? error.message : "请刷新 sub2api 页面后重试";
        toast.error(`sub2api 自动连接失败：${message}`, { ...workbenchMessageOptions.error, id: "sub2api-embed" });
    }
}
