import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, ScrollView, Share, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { File, Paths } from 'expo-file-system';
import { toByteArray } from 'base64-js';
import { useOnline, useRelay } from '../relay/context';
import { errorMessage } from '@agento/transport/protocol';
import { previewImageType } from './presentation';
import { Empty } from './ui/empty';
import { color, mono } from './theme';

type Artifact = { dataBase64: string; mime?: string; path: string };
const textual = (mime = '', path: string) => mime.startsWith('text/') || /json|javascript|xml|yaml|svg/.test(mime) || /\.(md|txt|log|csv|json|ts|tsx|js|jsx|py|swift|go|rs|ya?ml|toml|html?|css|sh|sql|svg|java|kt|c|cc|cpp|h|rb|php)$/i.test(path);
// A file the Agent referenced, read by the Mac from the conversation's working directory.
export default function ArtifactPreview() {
  const { key = '', path = '', output } = useLocalSearchParams<{ key: string; path: string;output?:string }>();
  const online = useOnline();
  return online ? <Preview key={JSON.stringify([key, path,output])} session={key} path={path} output={output} />
    : <Empty icon="wifiSlash" title="等待 Mac 连接" detail="恢复连接后会重新读取文件。" />;
}

function Preview({ session, path,output }: { session: string; path: string;output?:string }) {
  const { request } = useRelay();
  const [file, setFile] = useState<Artifact | null>(null), [error, setError] = useState('');
  useEffect(() => { let live = true; void (output?request('sessionOutput',{key:session,id:output}):request('artifact', { key: session, path })).then(v => { if (live) setFile(v); }, e => { if (live) setError(errorMessage(e)); }); return () => { live = false; }; }, [session, path, request,output]);
  // The host resolves line anchors and sandbox: prefixes before returning the file.
  const resolved = file?.path || path, name = resolved.split('/').pop() || '文件';
  const image = previewImageType(resolved, file?.mime);
  const text = useMemo(() => file && !image && textual(file.mime, resolved)
    ? new TextDecoder().decode(toByteArray(file.dataBase64)) : null, [file, image, resolved]);
  const share = () => {
    if (!file) return;
    if (text !== null && text.length) { void Share.share({ message: text }).catch(e => setError(errorMessage(e))); return; }
    const out = new File(Paths.cache, `preview-${Date.now()}-${name}`);
    try {
      out.create(); out.write(toByteArray(file.dataBase64));
      void Share.share({ url: out.uri }).catch(e => setError(errorMessage(e))).finally(() => { if (out.exists) out.delete(); });
    } catch (e) { setError(errorMessage(e)); }
  };
  return <>
    <Stack.Screen options={{ title: name }} />
    <Stack.Toolbar placement="left"><Stack.Toolbar.Button variant="done" onPress={() => router.back()}>完成</Stack.Toolbar.Button></Stack.Toolbar>
    <Stack.Toolbar placement="right"><Stack.Toolbar.Button icon="square.and.arrow.up" accessibilityLabel="分享" disabled={!file} onPress={share} /></Stack.Toolbar>
    {error ? <Empty icon="warning" title="无法打开文件" detail={error} />
      : !file ? <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator size="large" /></View>
      : image ? <ScrollView maximumZoomScale={4} minimumZoomScale={1} contentContainerStyle={{ flexGrow: 1 }} contentInsetAdjustmentBehavior="automatic"><Image source={{ uri: `data:${image};base64,${file.dataBase64}` }} resizeMode="contain" style={{ flex: 1, minHeight: 400 }} accessibilityLabel={name} /></ScrollView>
      : text === '' ? <Empty icon="doc" title="空文件" detail={name} />
      : text ? <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16 }}><ScrollView horizontal showsHorizontalScrollIndicator={false}><Text selectable style={{ fontFamily: mono, fontSize: 13, lineHeight: 19, color: color.label }}>{text.length > 200000 ? text.slice(0, 200000) + '\n…' : text}</Text></ScrollView></ScrollView>
      : <Empty icon="doc" title={name} detail={`${file.mime || '这个格式'}暂不支持在手机内预览，可以分享到其他 App 打开。`} />}
  </>;
}
