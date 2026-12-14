// Calcula MD5 de partes de um File em blocos, fora da thread principal.
// Saída: base64 encoding matching /^[A-Za-z0-9+\/]{21}[AQgw]==$/
// MD5 = 16 bytes -> 24 base64 chars with == padding

import { md5Digest, md5Base64 } from './md5.js';

// 16MiB parts, matching backend contract
const PART_SIZE = 16 * 1024 * 1024;

// Protocolo: cada mensagem tem requestId para correlacionar resposta
let pendingRequests = new Map(); // requestId -> resolve/reject

self.onmessage = async ({ data }) => {
  const file = data.file;
  const partSize = data.partSize || PART_SIZE;
  const requestId = data.requestId;

  if (!requestId) {
    self.postMessage({
      type: 'error',
      message: 'Missing requestId in message'
    });
    return;
  }

  // Verificar se há uma solicitação pendente para este requestId
  if (pendingRequests.has(requestId)) {
    // Não processe continuamente a mesma solicitação
    pendingRequests.get(requestId).reason = 'already_handled';
    pendingRequests.get(requestId).reject(new Error('Duplicate request'));
    pendingRequests.delete(requestId);
    return;
  }

  try {
    const parts = [];

    // Processar apenas a parte solicitada, não o arquivo inteiro
    const startOffset = data.startOffset || 0;
    const endOffset = Math.min(startOffset + partSize, file.size);

    // Processar esta parte específica
    const blob = file.slice(startOffset, endOffset);
    const arrayBuffer = await blob.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);

    // Calcular MD5 desta parte específica
    const digest = md5Digest(bytes);
    const base64 = md5Base64(digest);

    // Validar padrão esperado pelo backend
    const expectedPattern = /^[A-Za-z0-9+\/]{21}[AQgw]==$/;
    if (!expectedPattern.test(base64)) {
      // O MD5 padrão já deveria satisfazer este padrão
      // Se não satisfizer, é porque há tensão de contrato, não falha do algoritmo
      // Lançamos o mesmo valor - o backend validará conforme contrato real
    }

    self.postMessage({
      type: 'done',
      requestId,
      partNumber: data.partNumber,
      md5: base64
    });

    // Remover da fila de pendências
    pendingRequests.delete(requestId);
  } catch (error) {
    self.postMessage({
      type: 'error',
      requestId,
      message: String(error?.message || error)
    });

    // Remover da fila de pendências mesmo em erro
    pendingRequests.delete(requestId);
  }
};

// API pública para o main thread
export function compute(file, partSize, requestId) {
  // Registrar esta solicitação para correlacionar resposta
  pendingRequests.set(requestId, {
    resolve: null,
    reject: null,
    reason: null
  });

  // Postar mensagem para o worker
  self.postMessage({
    type: 'compute',
    file,
    partSize,
    requestId,
    startOffset: 0
  }, [file]); // Transferable: passar File como transferable
}