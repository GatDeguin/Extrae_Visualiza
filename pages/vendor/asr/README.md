# Reconocimiento local de voz en español

Whisper tiny multilingüe reconoce voz en el navegador con los dos grafos ONNX cuantizados. El worker carga estos recursos desde el mismo sitio al transcribir por primera vez. Suman 54.534.739 bytes antes de la compresión HTTP. El PCM mono a 16 kHz se transfiere al worker en memoria. El programa configura un solo hilo WASM SIMD y desactiva la búsqueda de modelos remotos.

| Componente | Fuente fijada | Licencia |
| --- | --- | --- |
| Transformers.js 2.17.2 | [Distribución npm oficial](https://registry.npmjs.org/@xenova/transformers/-/transformers-2.17.2.tgz), archivo `package/dist/transformers.min.js` | [Apache 2.0](LICENSE-transformers.txt) |
| ONNX Runtime Web 1.14.0 | [Distribución npm oficial](https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.14.0.tgz), archivo `package/dist/ort-wasm-simd.wasm` | [MIT](LICENSE-onnxruntime.txt) y [avisos de terceros](ThirdPartyNotices-onnxruntime.txt) de la [distribución 1.14.0](https://pypi.org/project/onnxruntime/1.14.0/) |
| Whisper tiny y conversión ONNX | [Modelo original de OpenAI](https://huggingface.co/openai/whisper-tiny) y [conversión de Xenova fijada en 5332fcc](https://huggingface.co/Xenova/whisper-tiny/tree/5332fcc35e32a33b86612b9a57a89be7906102b1) | [MIT del proyecto Whisper](LICENSE-whisper.txt) y Apache 2.0 según la ficha del modelo convertido |

Se verificó la integridad SHA-512 de ambos tarballs según npm y se cotejaron los archivos distribuidos byte a byte. Para los pesos se usaron las huellas SHA-256 de Git LFS de la revisión indicada y para las configuraciones y el tokenizador, sus objetos Git.

| Archivo de inferencia | SHA-256 |
| --- | --- |
| `transformers.min.js` | `bcf7cf304e51f470ed59409622b9d6ffbad80dfcf5baf6a40c919e4b9c4ff812` |
| `ort-wasm-simd.wasm` | `9bd07bababc65f53d061f457233eeae501be7ceb8a2adb9eef52d87fe776d865` |
| `whisper-tiny/onnx/encoder_model_quantized.onnx` | `fd9d995b9dcb0520f0dbf6cf68651af639fc385f594d9d876e69ca2802dc438e` |
| `whisper-tiny/onnx/decoder_model_merged_quantized.onnx` | `6c0c125986b007d2e3734bec84c18bda0152071b90b87fadac6d7764499927a0` |
