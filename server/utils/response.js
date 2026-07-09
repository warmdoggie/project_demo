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

module.exports = {
  sendError,
  sendSuccess
};
