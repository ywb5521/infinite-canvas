export type StorageMode = "browser" | "server";

export type RuntimeConfig = {
    /**
     * Google Analytics 4 的衡量 ID。
     */
    ANALYTICS_GA4_ID?: string;
    /**
     * 百度统计站点 ID。
     */
    ANALYTICS_BAIDU_ID?: string;
    /**
     * 首次使用时的默认渠道名称。
     */
    DEFAULT_CHANNEL_NAME?: string;
    /**
     * 首次使用时的默认渠道服务地址。
     */
    DEFAULT_CHANNEL_BASE_URL?: string;
};
