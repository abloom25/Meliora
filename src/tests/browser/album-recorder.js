/* global AudioWorkletProcessor, registerProcessor */
class AlbumRecorder extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0]?.[0]
    this.port.postMessage(channel ?? new Float32Array(128))
    return true
  }
}
registerProcessor('album-recorder', AlbumRecorder)
