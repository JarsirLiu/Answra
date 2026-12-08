/** 文件工具共享的字节上限；避免散落魔法值。 */

/** 超过该阈值的文件先做二进制探测；模型可见页大小由执行器统一预算。 */
export const READ_FILE_MAX_BYTES = 256 * 1024;
/** 超过整文件上限时先读取的头部窗口；用于在报“文件太大”前识别二进制。 */
export const BINARY_SNIFF_BYTES = 64 * 1024;
/** Read 一次扫描进内存的硬上限；模型可见内容由同一页内分页控制。 */
export const READ_SCAN_MAX_BYTES = 16 * 1024 * 1024;
export const EDIT_FILE_MAX_BYTES = 1024 * 1024;
