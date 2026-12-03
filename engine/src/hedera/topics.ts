import { Client, Key, PrivateKey, TopicCreateTransaction, TopicMessageSubmitTransaction, TopicUpdateTransaction } from '@hashgraph/sdk';

/** Create a topic. `submitKey = null` makes it open to everyone. `adminKey` lets that key change the submit key later. */
export async function createTopic(client: Client, submitKey: Key | null, memo: string, adminKey?: PrivateKey): Promise<string> {
  const tx = new TopicCreateTransaction().setTopicMemo(memo.slice(0, 100));
  if (submitKey) tx.setSubmitKey(submitKey);
  if (adminKey) tx.setAdminKey(adminKey.publicKey);
  tx.freezeWith(client);
  const signed = adminKey ? await tx.sign(adminKey) : tx;
  const res = await signed.execute(client);
  return (await res.getReceipt(client)).topicId!.toString();
}

export async function updateSubmitKey(client: Client, topicId: string, adminKey: PrivateKey, submitKey: Key): Promise<string> {
  const tx = await new TopicUpdateTransaction().setTopicId(topicId).setSubmitKey(submitKey).freezeWith(client).sign(adminKey);
  const res = await tx.execute(client);
  await res.getReceipt(client);
  return res.transactionId.toString();
}

/** The client's operator pays the fee; `signer` signs as the submit key. Pass `signer = null` for open topics. */
export async function postMessage(client: Client, topicId: string, signer: PrivateKey | null, msg: unknown): Promise<string> {
  const tx = new TopicMessageSubmitTransaction().setTopicId(topicId).setMessage(JSON.stringify(msg)).freezeWith(client);
  const signed = signer ? await tx.sign(signer) : tx;
  const res = await signed.execute(client);
  await res.getReceipt(client);
  return res.transactionId.toString();
}
