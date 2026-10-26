function sendSuccess(res, data = {}, status = 200) {
  res.status(status).json({
    success: true,
    data,
    error: null
  });
}

function sendError(res, status, code, message, details) {
  res.status(status).json({
    success: false,
    data: null,
    error: {
      code,
      message,
      ...(details ? { details } : {})
    }
  });
}

function requestErrorResponse(error) {
  let status = error.status && error.code ? error.status : 500;
  let code = error.code || "INTERNAL_ERROR";
  let message;
  const imageLimitMb = Number(process.env.UPLOAD_MAX_SIZE || 30 * 1024 * 1024) / 1024 / 1024;
  const fileLimit = Number(process.env.UPLOAD_MAX_FILES || 8);
  if (code === "LIMIT_FILE_SIZE") {
    status = 413;
    message = `图片太大，单张需小于 ${imageLimitMb} MB。请压缩图片后重新上传。`;
  } else if (code === "LIMIT_FILE_COUNT") {
    status = 400;
    message = `图片数量太多，一次最多上传 ${fileLimit} 张。请分批上传。`;
  } else if (code === "LIMIT_UNEXPECTED_FILE") {
    status = 400;
    message = `上传内容不符合要求，请重新选择图片，一次最多 ${fileLimit} 张。`;
  } else if (["LIMIT_FIELD_VALUE", "LIMIT_FIELD_KEY", "LIMIT_FIELD_COUNT", "LIMIT_PART_COUNT"].includes(code)) {
    status = 400;
    message = "上传内容过多或填写内容太长，请减少图片或缩短填写内容后重新提交。";
  } else if (code === "UNAUTHORIZED") {
    message = error.message === "Invalid email or password"
      ? "邮箱或密码不正确，请检查后重新输入。"
      : "登录状态已失效或尚未登录，请重新登录后继续。";
  } else if (code === "FORBIDDEN") {
    message = "当前账号没有此操作的权限，请联系管理员。";
  } else if (code === "CONFLICT" && error.message === "email is already registered") {
    message = "该邮箱已被注册，请使用其他邮箱或登录已有账号。";
  } else if (code === "PRIVATE_OBJECT_UNAVAILABLE") {
    message = "图片暂时无法读取，请稍后重试；若持续出现，请联系管理员检查文件存储。";
  } else if (code === "IMAGE_ASSET_UNAVAILABLE") {
    message = "产品图或参考图文件已失效，请重新上传后再生成。";
  } else if (code === "PROVIDER_CAPABILITY_UNSUPPORTED") {
    message = "当前模型不支持这项图片操作，请更换模型后重试。";
  } else if (code === "CONFIGURATION_ERROR") {
    message = "图片服务配置尚未就绪，请联系管理员检查配置后再试。";
  } else if (code === "PLAN_NOT_CONFIRMED") {
    message = "生成方案尚未确认，请先检查并确认方案后再生成图片。";
  } else if (code === "PLAN_NOT_REVIEWED") {
    message = "图片分析和审核尚未完成，请先完成分析和审核后再生成方案。";
  } else if (code === "VALIDATION_ERROR") {
    const validationCopy = {
      "Image exceeds the maximum upload size": `图片太大，单张需小于 ${imageLimitMb} MB。请压缩图片后重新上传。`,
      "Uploaded images exceed the total size limit": `本次图片总大小太大，请压缩或减少图片，将总大小控制在 ${Number(error.details?.limit || process.env.UPLOAD_MAX_TOTAL_SIZE || 30 * 1024 * 1024) / 1024 / 1024} MB 以内后重新上传。`,
      "Only png, jpg, webp and gif images are supported": "图片格式不支持，请转换为 JPG、PNG、WebP 或 GIF 后重新上传。",
      "Image file extension is not supported": "图片格式不支持，请转换为 JPG、PNG、WebP 或 GIF 后重新上传。",
      "Image signature is not a supported type": "文件内容不是支持的图片格式，请用图片软件导出为 JPG、PNG、WebP 或 GIF 后重新上传。",
      "Image signature could not be read": "图片文件可能已损坏，请重新导出图片后上传。",
      "Image metadata could not be read": "图片文件可能已损坏，请重新导出图片后上传。",
      "Image dimensions are invalid": "图片尺寸无效，请重新导出有效的图片后上传。",
      "Image exceeds the maximum pixel count": "图片像素过多，请降低分辨率后重新上传。",
      "Uploaded images exceed the decoded image limit": "本次图片总像素或动图帧数过多，请降低分辨率、减少图片或改用静态图片后上传。",
      "Uploaded file is not a supported image": "图片无法读取，可能格式不支持或文件已损坏，请重新导出为 JPG、PNG、WebP 或 GIF 后上传。",
      "Image bytes are required": "没有收到图片内容，请重新选择图片后上传。"
    };
    message = validationCopy[error.message] || (/\p{Script=Han}/u.test(error.message || "")
      ? error.message : "输入内容不符合要求，请检查已选图片和填写内容后重新提交。");
  } else if (error.status && error.code) {
    message = /\p{Script=Han}/u.test(error.message || "") ? error.message
      : status === 404 ? "找不到所需内容，请刷新页面后重新选择。"
        : status === 409 ? "本次操作与当前状态冲突，请刷新页面确认当前状态；若仍无法操作，请联系管理员。"
          : status === 429 ? "请求过于频繁，请稍后重试。"
            : status >= 500 ? "服务暂时无法完成请求，请稍后重试；若持续出现，请联系管理员。"
              : "本次操作未能完成，请检查输入内容后重试。";
  } else {
    code = "INTERNAL_ERROR";
    message = "服务器暂时无法完成本次操作，原因尚未确认。请稍后重试；若持续出现，请联系管理员。";
  }
  return { status, code, message, details: error.status && error.code ? error.details : undefined };
}

module.exports = {
  sendError,
  requestErrorResponse,
  sendSuccess
};
