// Classic worker for Docstream's self-hosted browser distribution.
self.onmessage = async ({ data }) => {
  try {
    self.setImmediate = (callback) => setTimeout(callback, 0);
    importScripts('./officeparser.browser.js');
    const parsed = await self.officeParser.parseOffice(data.bytes, {
      extractAttachments: false, ocr: false,
    });
    self.postMessage({ content: parsed.content });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
