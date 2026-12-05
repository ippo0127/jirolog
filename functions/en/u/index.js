// 英語版の公開プロフィール（/en/u/?h=ID）のシェアのカード。中身は日本語版と同じ（functions/u/index.js）
import { personalize } from "../../u/index.js";

export const onRequestGet = (ctx) => personalize(ctx, "en");
