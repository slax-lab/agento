import { useState } from 'react';
import { Image, Modal, Pressable, ScrollView, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { embeddedImages } from '@agento/core/media';

type Pictures = ReturnType<typeof embeddedImages>;

export function InlineMedia({ images }: { images: Pictures }) {
  const [selected, setSelected] = useState<string>();
  const close = () => setSelected(undefined);
  if (!images.length) return null;
  return (
    <>
      {images.map(({ data, mime, name }, i) => {
        const uri = 'data:' + mime + ';base64,' + data;
        return (
          <Pressable
            key={i}
            accessibilityRole="imagebutton"
            accessibilityLabel={'查看 ' + name}
            onPress={() => setSelected(uri)}
            style={{ maxWidth: '100%', width: 192, marginBottom: 6 }}
          >
            <Image source={{ uri }} resizeMode="contain" style={{ height: 144, borderRadius: 12 }} />
          </Pressable>
        );
      })}
      {!!selected && (
        <Modal animationType="fade" onRequestClose={close} visible>
          <SafeAreaView style={{ flex: 1, backgroundColor: '#000' }}>
            <Pressable
              accessibilityRole="button"
              onPress={close}
              style={{ alignSelf: 'flex-end', padding: 16 }}
            >
              <Text style={{ color: '#fff', fontSize: 17 }}>关闭</Text>
            </Pressable>
            <ScrollView
              contentContainerStyle={{ flex: 1 }}
              maximumZoomScale={5}
              minimumZoomScale={1}
              centerContent
            >
              <Image source={{ uri: selected }} resizeMode="contain" style={{ flex: 1 }} />
            </ScrollView>
          </SafeAreaView>
        </Modal>
      )}
    </>
  );
}
