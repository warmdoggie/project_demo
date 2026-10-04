const apimartProvider = require("../providers/apimartProvider");
const mockProvider = require("./testImageGenerationFixture");

apimartProvider.generate = mockProvider.generate;
const { app, ready } = require("../index");

ready.then(() => {
  app.listen(Number(process.env.PORT || 3000), () => {
    console.log(`Backend server listening on http://localhost:${process.env.PORT || 3000}`);
  });
}).catch((error) => {
  console.error("Failed to initialize backend storage");
  console.error(error);
  process.exit(1);
});
