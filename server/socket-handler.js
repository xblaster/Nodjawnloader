import { streamDownload } from './download-service.js';

export function setupSocketHandlers(io) {
  const downloadNamespace = io.of('/download');

  downloadNamespace.on('connection', (socket) => {
    let activeAbortController = null;

    // Signal connection readiness to client
    socket.emit('connected', { socketId: socket.id });

    // Handle download request
    socket.on('download', async (payload) => {
      const url = typeof payload === 'string' ? payload : payload?.url;
      const platform = (typeof payload === 'object' && payload?.platform) || 'windows';

      if (!url) {
        socket.emit('error', { message: 'A valid download URL must be provided.' });
        return;
      }

      console.log(`[Socket] Received download request: ${url} (platform: ${platform})`);

      // If a download is already in progress on this socket, cancel previous
      if (activeAbortController) {
        activeAbortController.abort();
        activeAbortController = null;
      }

      activeAbortController = new AbortController();
      const signal = activeAbortController.signal;

      socket.emit('downloading', { url });

      try {
        await streamDownload(url, {
          signal,
          platform,
          onMetadata: ({ size, name, mimeType }) => {
            console.log(`[Socket] Metadata: name="${name}", size=${size}, mime="${mimeType}"`);
            socket.emit('metadata', { size, name, mimeType });
          },
          onData: (chunk, offset) => {
            // Socket.IO supports native binary Uint8Array / Buffer attachments.
            // Transmitted as raw binary frames with zero base64 overhead.
            socket.emit('data', {
              offset,
              chunk, // Uint8Array received by browser as ArrayBuffer
            });
          },
          onEnd: () => {
            console.log(`[Socket] Stream completed successfully for: ${url}`);
            activeAbortController = null;
            socket.emit('end');
          },
          onError: (err) => {
            console.error(`[Socket] Stream error:`, err.message);
            activeAbortController = null;
            if (!signal.aborted) {
              socket.emit('error', {
                message: err.message || 'Download failed due to an error.',
              });
            }
          },
        });
      } catch (err) {
        console.error(`[Socket] Stream processing caught exception:`, err.message);
        activeAbortController = null;
        if (!signal.aborted) {
          socket.emit('error', { message: err.message || 'Stream processing failed.' });
        }
      }
    });

    // Handle cancel request from client
    socket.on('cancel', () => {
      if (activeAbortController) {
        console.log(`[Socket] Download cancelled by user.`);
        activeAbortController.abort();
        activeAbortController = null;
        socket.emit('cancelled', { message: 'Download cancelled by user.' });
      }
    });

    // Clean up when client disconnects
    socket.on('disconnect', () => {
      if (activeAbortController) {
        activeAbortController.abort();
        activeAbortController = null;
      }
    });
  });
}
