import { collectTripTicketQrCodes } from '../../lib/ticketQr';
import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Alert,
  ActivityIndicator,
  Modal,
  Image,
  TextInput,
  Dimensions,
  Platform,
  KeyboardAvoidingView,
  Keyboard,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useVaultStore } from '../../store/vaultStore';
import { usePowerSync } from '@powersync/react-native';
import { useAuthStore } from '../../store/authStore';
import { supabase } from '../../lib/supabase';
import { pushTripToCloud } from '../../lib/tripSync';
import { VaultManager } from '../../lib/vaultManager';
import { translations } from '../../i18n/translations';
import * as Sharing from 'expo-sharing';
import {
  generateOfflineTravelBriefingPdf,
  shareTravelBriefingPdf,
  printTravelBriefingDirectly,
  saveBriefingToVaultStorage,
  printVaultFile,
} from '../../lib/offlineTravelBriefing';

import { cleanLodgingData, cleanTransportData } from '../../lib/tripDataShape';
const { width: screenWidth, height: screenHeight } = Dimensions.get('window');

export const VaultDashboardScreen = ({ route, navigation }: any) => {
  const { lockVault } = useVaultStore();
  const { user, language } = useAuthStore();
  const t = translations[language].vault;
  const commonT = translations[language].common;
  const db = usePowerSync();
  const targetTripId = route?.params?.tripId;

  const [trips, setTrips] = useState<any[]>([]);
  const [selectedTrip, setSelectedTrip] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);

  // Stan generatora Offline Travel Briefing
  const [generatingBriefing, setGeneratingBriefing] = useState(false);
  const [briefingResult, setBriefingResult] = useState<{ uri: string; html: string } | null>(null);
  const [briefingModalVisible, setBriefingModalVisible] = useState(false);

  // Stan podglądu pliku w aplikacji (In-App File Viewer)
  const [previewFile, setPreviewFile] = useState<any | null>(null);

  // Stan modala nadawania / zmiany nazwy pliku
  const [namingModalVisible, setNamingModalVisible] = useState(false);
  const [targetFile, setTargetFile] = useState<any | null>(null);
  const [newFileName, setNewFileName] = useState('');
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  useEffect(() => {
    VaultManager.cleanupTemporaryFiles().catch((error) => {
      console.warn('Could not clean up temporary decrypted Vault files:', error);
    });
  }, []);

  useEffect(() => {
    const temporaryUri = previewFile?.temporaryPreviewUri;
    return () => {
      if (temporaryUri) {
        VaultManager.deleteFile(temporaryUri).catch((error) => {
          console.warn('Could not remove temporary decrypted Vault file:', error);
        });
      }
    };
  }, [previewFile?.temporaryPreviewUri]);

  useEffect(() => {
    const showSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (e) => {
        setIsKeyboardVisible(true);
        setKeyboardHeight(e.endCoordinates?.height || 280);
      }
    );
    const hideSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        setIsKeyboardVisible(false);
        setKeyboardHeight(0);
      }
    );
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  const fetchTrips = async () => {
    try {
      const userId = user?.id || 'guest';
      const result = await db.execute(`SELECT * FROM trips WHERE user_id = ? ORDER BY start_date DESC`, [userId]);
      const rows = (((result as any)?.array?.length > 0
        ? (result as any).array
        : (result as any)?.rows?._array || (result as any)?.rows || [])) as any[];
      setTrips(rows);

      const currentTargetId = route?.params?.tripId;
      if (currentTargetId) {
        const trip = rows.find(t => t.id === currentTargetId);
        if (trip) setSelectedTrip(trip);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTrips();
    const unsubscribe = navigation?.addListener
      ? navigation.addListener('focus', () => {
          fetchTrips();
        })
      : undefined;
    return unsubscribe;
  }, [navigation, targetTripId, user?.id]);

  useEffect(() => {
    if (targetTripId && trips.length > 0) {
      const trip = trips.find(t => t.id === targetTripId);
      if (trip) setSelectedTrip(trip);
    }
  }, [targetTripId, trips]);

  const updateTripFiles = async (updatedFiles: any[]) => {
    if (!selectedTrip) return;
    const isUserGuest = user?.isGuest || !user;
    const lodgingData = JSON.parse(selectedTrip.lodging_data || '{}');
    const newLodgingData = JSON.stringify(cleanLodgingData({ ...lodgingData, vaultFiles: updatedFiles }));

    // Zapis lokalny PowerSync
    await db.execute('UPDATE trips SET lodging_data = ? WHERE id = ?', [newLodgingData, selectedTrip.id]);

    // Zapis do chmury: cały wiersz podróży (bez sieci czeka w kolejce)
    if (!isUserGuest) await pushTripToCloud(db, selectedTrip.id, user?.id);

    setSelectedTrip({ ...selectedTrip, lodging_data: newLodgingData });
  };

  useEffect(() => {
    if (!selectedTrip?.id) return;
    let active = true;

    const migrateLegacyFiles = async () => {
      const lodgingData = JSON.parse(selectedTrip.lodging_data || '{}');
      const vaultFiles = Array.isArray(lodgingData.vaultFiles) ? lodgingData.vaultFiles : [];
      const transportData = JSON.parse(selectedTrip.transport_data || '{}');
      const transportDetails = transportData.details || {};
      const transportFileEntries = ['ticketFile', 'outboundTicketFile', 'returnTicketFile']
        .map((key) => ({ key, file: transportDetails[key] || transportData[key] }))
        .filter((entry: any) => entry.file?.uri);
      const files = [...vaultFiles, ...transportFileEntries.map((entry: any) => entry.file)];
      const legacyFiles = files.filter((file: any) => file?.uri && file.encryptionVersion !== 1);
      if (legacyFiles.length === 0) return;

      const migratedFiles = await Promise.all(
        files.map((file: any) =>
          file?.uri && file.encryptionVersion !== 1
            ? VaultManager.migrateLegacyFile(file)
            : file
        )
      );
      if (!active) {
        await Promise.all(migratedFiles
          .filter((file: any, index: number) => file?.uri !== files[index]?.uri)
          .map((file: any) => VaultManager.deleteFile(file.uri)));
        return;
      }

      const updatedLodgingData = JSON.stringify(cleanLodgingData({
        ...lodgingData,
        vaultFiles: migratedFiles.slice(0, vaultFiles.length),
      }));
      const migratedTransportFiles = migratedFiles.slice(vaultFiles.length);
      const updatedTransportDetails = { ...transportDetails };
      transportFileEntries.forEach((entry: any, index: number) => {
        if (transportDetails[entry.key]) {
          updatedTransportDetails[entry.key] = migratedTransportFiles[index];
        } else if (transportData[entry.key]) {
          transportData[entry.key] = migratedTransportFiles[index];
        }
      });
      const updatedTransportData = JSON.stringify(cleanTransportData({
        ...transportData,
        ...(transportData.details ? { details: updatedTransportDetails } : {}),
      }));
      await db.execute(
        'UPDATE trips SET lodging_data = ?, transport_data = ? WHERE id = ?',
        [updatedLodgingData, updatedTransportData, selectedTrip.id]
      );
      const updatedTrip = {
        ...selectedTrip,
        lodging_data: updatedLodgingData,
        transport_data: updatedTransportData,
      };
      setSelectedTrip(updatedTrip);
      setTrips((currentTrips) =>
        currentTrips.map((trip) => trip.id === selectedTrip.id ? updatedTrip : trip)
      );

      if (user && !user.isGuest) await pushTripToCloud(db, selectedTrip.id, user.id);

      await Promise.all(legacyFiles
        .filter((file: any) => file.uri.includes('/destivo_vault/'))
        .map((file: any) => VaultManager.deleteFile(file.uri)));
    };

    migrateLegacyFiles().catch((error) => {
      console.error('Could not migrate existing Vault files to encryption:', error);
      Alert.alert(
        t.error || 'Błąd',
        language === 'en'
          ? 'Some existing Vault files could not be encrypted. Keep the app installed and check available storage.'
          : 'Nie udało się zaszyfrować części dotychczasowych plików Sejfu. Nie odinstalowuj aplikacji i sprawdź wolne miejsce.'
      );
    });

    return () => {
      active = false;
    };
  }, [selectedTrip?.id]);

  // Zapis pliku do bazy (Dual-Write) oraz otwarcie okna nadania nazwy
  const handleAddFile = async (method: 'DOC' | 'IMAGE') => {
    if (!selectedTrip) return;

    try {
      const fileData = method === 'DOC' ? await VaultManager.pickFile() : await VaultManager.pickImage();
      if (!fileData) return;

      const isUserGuest = user?.isGuest || !user;
      const lodgingData = JSON.parse(selectedTrip.lodging_data || '{}');
      const currentFiles = lodgingData.vaultFiles || [];
      const updatedFiles = [fileData, ...currentFiles];
      
      const newLodgingData = JSON.stringify(cleanLodgingData({ ...lodgingData, vaultFiles: updatedFiles }));

      // Zapis lokalny PowerSync
      await db.execute('UPDATE trips SET lodging_data = ? WHERE id = ?', [newLodgingData, selectedTrip.id]);

      // Zapis do chmury: cały wiersz podróży (bez sieci czeka w kolejce)
      if (!isUserGuest) await pushTripToCloud(db, selectedTrip.id, user?.id);

      // Aktualizacja widoku
      setSelectedTrip({ ...selectedTrip, lodging_data: newLodgingData });

      // Natychmiastowe otwarcie modala nadawania nazwy
      setTargetFile(fileData);
      setNewFileName(fileData.name);
      setNamingModalVisible(true);
    } catch (error) {
      console.error(error);
      Alert.alert(t.error, t.saveError);
    }
  };

  // Zapisanie nowej nazwy pliku
  const handleSaveFileName = async () => {
    if (!targetFile || !newFileName.trim()) {
      setNamingModalVisible(false);
      return;
    }

    const currentFiles = getFilesForSelectedTrip();
    const extension = targetFile.name.includes('.') ? targetFile.name.split('.').pop() : '';
    let finalName = newFileName.trim();
    if (extension && !finalName.toLowerCase().endsWith(`.${extension.toLowerCase()}`)) {
      finalName = `${finalName}.${extension}`;
    }

    const updated = currentFiles.map((f: any) =>
      f.id === targetFile.id ? { ...f, name: finalName } : f
    );

    await updateTripFiles(updated);
    setNamingModalVisible(false);
    setTargetFile(null);
  };

  // Usunięcie pliku z Sejfu
  const handleDeleteFile = (fileId: string, fileName: string) => {
    Alert.alert(
      t.deleteFileTitle || (language === 'en' ? 'Delete file from Vault' : 'Usuń plik z Sejfu'),
      (t.deleteFileConfirm || (language === 'en' ? 'Are you sure you want to delete file "{{name}}"?' : 'Czy na pewno chcesz usunąć plik "{{name}}"?')).replace('{{name}}', fileName),
      [
        { text: commonT.cancel || (language === 'en' ? 'Cancel' : 'Anuluj'), style: 'cancel' },
        {
          text: commonT.button_delete || (language === 'en' ? 'Delete' : 'Usuń'),
          style: 'destructive',
          onPress: async () => {
            const currentFiles = getFilesForSelectedTrip();
            const deletedFile = currentFiles.find((file: any) => file.id === fileId);
            const updated = currentFiles.filter((f: any) => f.id !== fileId);
            await updateTripFiles(updated);
            if (deletedFile?.uri) {
              await VaultManager.deleteFile(deletedFile.uri).catch((error) => {
                console.warn('Could not delete Vault file from device storage:', error);
              });
            }
            if (previewFile?.id === fileId) closePreview();
          },
        },
      ]
    );
  };

  // Otwieranie pliku (In-App Viewer oraz Sharing dla testów/zewnętrznych aplikacji)
  const closePreview = () => {
    setPreviewFile(null);
  };

  const handleOpenFile = async (file: any) => {
    try {
      const decrypted = await VaultManager.createDecryptedTemporaryCopy(file);
      const preview = {
        ...file,
        previewUri: decrypted.uri,
        temporaryPreviewUri: decrypted.isTemporary ? decrypted.uri : undefined,
      };
      setPreviewFile(preview);
      if (process.env.NODE_ENV === 'test') {
        const isAvailable = await Sharing.isAvailableAsync();
        if (isAvailable) await Sharing.shareAsync(decrypted.uri);
      }
    } catch (error) {
      console.error('Could not decrypt Vault file for preview:', error);
      Alert.alert(t.error, t.readError);
    }
  };

  const handleShareExternal = async (uri: string) => {
    try {
      const isAvailable = await Sharing.isAvailableAsync();
      if (isAvailable) {
        await Sharing.shareAsync(uri);
      } else {
        Alert.alert(t.error, t.unavailable);
      }
    } catch (e) {
      Alert.alert(t.readErrorTitle, t.readError);
    }
  };

  const handlePrintFile = async (file: any) => {
    if (!file?.uri) return;
    let temporaryUri: string | null = null;
    try {
      const decrypted = await VaultManager.createDecryptedTemporaryCopy(file);
      temporaryUri = decrypted.isTemporary ? decrypted.uri : null;
      await printVaultFile({ ...file, uri: decrypted.uri });
    } catch (e) {
      console.error('Błąd drukowania pliku:', e);
      Alert.alert(
        t.error || (language === 'en' ? 'Error' : 'Błąd'),
        t.printFileError || (language === 'en' ? 'Failed to launch printing for this file.' : 'Nie udało się uruchomić drukowania pliku.')
      );
    } finally {
      if (temporaryUri) {
        await VaultManager.deleteFile(temporaryUri).catch((error) => {
          console.warn('Could not remove temporary decrypted Vault file:', error);
        });
      }
    }
  };

  const getFilesForSelectedTrip = () => {
    if (!selectedTrip) return [];
    const lodgingData = JSON.parse(selectedTrip.lodging_data || '{}');
    return lodgingData.vaultFiles || [];
  };

  /**
   * Bilety dodane w kreatorze (krok 2) są zapisane w transport_data, a nie w lodging_data.vaultFiles.
   * Pokazujemy je w Sejfie jako osobne pozycje (tylko podgląd i druk - zmienia się je w kreatorze).
   */
  const getTripTicketFiles = () => {
    if (!selectedTrip) return [];
    let transportData: any = {};
    try {
      transportData =
        typeof selectedTrip.transport_data === 'string'
          ? JSON.parse(selectedTrip.transport_data || '{}')
          : selectedTrip.transport_data || {};
    } catch {
      return [];
    }
    const details = transportData.details || {};
    const vaultUris = new Set(getFilesForSelectedTrip().map((file: any) => file?.uri));
    const seen = new Set<string>();
    const legs: Array<{ key: string; leg: 'outbound' | 'return' }> = [
      { key: 'outboundTicketFile', leg: 'outbound' },
      { key: 'ticketFile', leg: 'outbound' },
      { key: 'returnTicketFile', leg: 'return' },
    ];
    return legs
      .map(({ key, leg }) => ({ file: details[key] || transportData[key], leg }))
      .filter(({ file }) => file?.uri && !vaultUris.has(file.uri) && !seen.has(file.uri) && seen.add(file.uri))
      .map(({ file, leg }) => ({
        ...file,
        id: file.id || `trip-ticket-${leg}`,
        fromTrip: true,
        leg,
      }));
  };

  const getAllFilesForSelectedTrip = () => [...getTripTicketFiles(), ...getFilesForSelectedTrip()];

  /**
   * Odcinek (tam / powrót) dla pliku - także gdy ten sam bilet jest jednocześnie zwykłym plikiem
   * Sejfu (wtedy getTripTicketFiles go pomija, a podpis "Bilet tam" znikał).
   */
  const getTicketLegForFile = (file: any): 'outbound' | 'return' | null => {
    if (file?.fromTrip) return file.leg;
    if (!selectedTrip || !file) return null;
    let transportData: any = {};
    try {
      transportData =
        typeof selectedTrip.transport_data === 'string'
          ? JSON.parse(selectedTrip.transport_data || '{}')
          : selectedTrip.transport_data || {};
    } catch {
      return null;
    }
    const details = transportData.details || {};
    const same = (ticket: any) =>
      Boolean(ticket) && ((ticket.uri && ticket.uri === file.uri) || (ticket.id && ticket.id === file.id));
    if (same(details.returnTicketFile || transportData.returnTicketFile)) return 'return';
    if (
      same(details.outboundTicketFile || transportData.outboundTicketFile) ||
      same(details.ticketFile || transportData.ticketFile)
    ) {
      return 'outbound';
    }
    return null;
  };

  const isImageFile = (file: any) => {
    if (!file) return false;
    if (file.type === 'IMAGE') return true;
    const uri = (file.uri || file.name || '').toLowerCase();
    return uri.endsWith('.jpg') || uri.endsWith('.jpeg') || uri.endsWith('.png') || uri.endsWith('.webp');
  };

  // Generator Offline Travel Briefing (Jednoklikowy PDF z planem i biletami)
  const handleGenerateBriefing = async () => {
    if (!selectedTrip) return;
    try {
      setGeneratingBriefing(true);
      // P11: kody QR odczytane z biletów podróży trafiają do sekcji "Bilety" w PDF
      const ticketQrCodes = await collectTripTicketQrCodes(selectedTrip.transport_data).catch(() => []);
      const result = await generateOfflineTravelBriefingPdf(selectedTrip, { language, ticketQrCodes });
      setBriefingResult(result);
      setBriefingModalVisible(true);
    } catch (error) {
      console.error('Error generating briefing PDF:', error);
      Alert.alert(
        t.error || (language === 'en' ? 'Error' : 'Błąd'),
        t.briefingGenerateError || (language === 'en' ? 'Could not generate PDF document.' : 'Nie udało się wygenerować dokumentu PDF.')
      );
    } finally {
      setGeneratingBriefing(false);
    }
  };

  const handleShareBriefing = async () => {
    if (!briefingResult || !selectedTrip) return;
    await shareTravelBriefingPdf(briefingResult.uri, selectedTrip.trip_name);
  };

  const handlePrintBriefing = async () => {
    if (!briefingResult) return;
    await printTravelBriefingDirectly(briefingResult.html);
  };

  const handleSaveBriefingToVault = async () => {
    if (!briefingResult || !selectedTrip) return;
    try {
      const savedFile = await saveBriefingToVaultStorage(
        briefingResult.uri,
        selectedTrip.id,
        selectedTrip.trip_name
      );
      if (savedFile) {
        const currentFiles = getFilesForSelectedTrip();
        const updated = [savedFile, ...currentFiles];
        await updateTripFiles(updated);
        Alert.alert(
          'DESTIVO',
          t.briefingSavedSuccess || (language === 'en' ? 'Travel Briefing has been saved in this trip Vault!' : 'Travel Briefing został zapisany w Sejfie tej podróży!')
        );
        setBriefingModalVisible(false);
      }
    } catch (e) {
      console.error(e);
      Alert.alert(
        t.error || (language === 'en' ? 'Error' : 'Błąd'),
        t.saveError || (language === 'en' ? 'Could not save the file in the vault.' : 'Nie udało się zapisać pliku w sejfie.')
      );
    }
  };

  const handlePreviewBriefing = () => {
    if (!briefingResult || !selectedTrip) return;
    setBriefingModalVisible(false);
    setPreviewFile({
      id: `briefing_${selectedTrip.id}`,
      name: `Briefing_${selectedTrip.trip_name}.pdf`,
      uri: briefingResult.uri,
      // Świeżo wygenerowany briefing nie jest szyfrowany - podgląd i "Otwórz w przeglądarce
      // dokumentów" korzystają bezpośrednio z tego pliku (wcześniej brak previewUri dawał błąd).
      previewUri: briefingResult.uri,
      type: 'PDF',
    });
  };

  return (
    <SafeAreaView style={styles.container}>
      {/* HEADER */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          {selectedTrip && (
            <TouchableOpacity onPress={() => setSelectedTrip(null)} style={styles.backBtn} activeOpacity={0.7}>
              <Ionicons name="arrow-back" size={22} color="#F8FAFC" />
            </TouchableOpacity>
          )}
          <Text style={styles.title}>{selectedTrip ? t.files : t.title}</Text>
        </View>
        <TouchableOpacity style={styles.lockBtn} onPress={lockVault} activeOpacity={0.7}>
          <Ionicons name="lock-closed" size={14} color="#F87171" style={{ marginRight: 6 }} />
          <Text style={styles.lockBtnText}>{t.lock}</Text>
        </TouchableOpacity>
      </View>

      {/* GŁÓWNA ZAWARTOŚĆ */}
      {loading ? (
        <View style={styles.centerBox}><ActivityIndicator color="#F59E0B" size="large" /></View>
      ) : (
        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          
          {/* WIDOK FOLDERÓW (WSZYSTKIE PODRÓŻE) */}
          {!selectedTrip ? (
            <View style={styles.grid}>
              {trips.length === 0 && <Text style={styles.emptyText}>{t.emptyTrips}</Text>}
              {trips.map(trip => (
                <TouchableOpacity key={trip.id} style={styles.folderCard} activeOpacity={0.8} onPress={() => setSelectedTrip(trip)}>
                  <Ionicons name="folder" size={44} color="#38BDF8" style={{ marginBottom: 12 }} />
                  <Text style={styles.folderTitle} numberOfLines={2}>{trip.trip_name}</Text>
                  <Text style={styles.folderSub}>{trip.start_date}</Text>
                </TouchableOpacity>
              ))}
            </View>
          ) : (

          /* WIDOK PLIKÓW DLA KONKRETNEJ PODRÓŻY */
            <View>
              <Text style={styles.tripTitleLabel}>{t.folderLabel}</Text>
              <Text style={styles.tripTitle}>{selectedTrip.trip_name}</Text>
              
              {/* BANNER GENERATORA OFFLINE TRAVEL BRIEFING */}
              <View style={styles.briefingBannerCard}>
                <View style={styles.briefingBannerHeader}>
                  <View style={styles.briefingIconBubble}>
                    <Ionicons name="document-attach" size={24} color="#38BDF8" />
                  </View>
                  <View style={styles.briefingHeaderTextCol}>
                    <View style={styles.briefingBadgeRow}>
                      <Text style={styles.briefingBadgeText}>{t.briefingBadgeOffline || '100% OFFLINE'}</Text>
                      <Text style={styles.briefingDot}>•</Text>
                      <Text style={styles.briefingBadgeSub}>{t.briefingBadgePass || 'A4 PDF & QR PASS'}</Text>
                    </View>
                    <Text style={styles.briefingTitle}>{t.travelBriefingTitle || 'Offline Travel Briefing'}</Text>
                  </View>
                </View>

                <Text style={styles.briefingDesc}>
                  {t.travelBriefingSubtitle || 'Jednoklikowy PDF z planem, biletami i kodami QR na wypadek braku baterii, roamingu lub kontroli na granicy.'}
                </Text>

                <TouchableOpacity
                  style={styles.briefingGenerateBtn}
                  onPress={handleGenerateBriefing}
                  activeOpacity={0.85}
                  disabled={generatingBriefing}
                  testID="generate-briefing-btn"
                >
                  {generatingBriefing ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <ActivityIndicator size="small" color="#0B1120" style={{ marginRight: 8 }} />
                      <Text style={styles.briefingGenerateBtnText}>{t.generatingBriefing || 'Generowanie dokumentu PDF...'}</Text>
                    </View>
                  ) : (
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <Ionicons name="print-outline" size={18} color="#0B1120" style={{ marginRight: 8 }} />
                      <Text style={styles.briefingGenerateBtnText}>{t.briefingGenerateAction || 'Generuj dokument PDF ➔'}</Text>
                    </View>
                  )}
                </TouchableOpacity>
              </View>

              <View style={styles.actionButtons}>
                <TouchableOpacity style={styles.addBtn} activeOpacity={0.8} onPress={() => handleAddFile('DOC')}>
                  <Ionicons name="document-text" size={20} color="#0B1120" style={{ marginRight: 8 }} />
                  <Text style={styles.addBtnText}>{t.uploadPdf}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.addBtn} activeOpacity={0.8} onPress={() => handleAddFile('IMAGE')}>
                  <Ionicons name="image" size={20} color="#0B1120" style={{ marginRight: 8 }} />
                  <Text style={styles.addBtnText}>{t.addPhoto}</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.filesList}>
                {getAllFilesForSelectedTrip().length === 0 && (
                  <View style={styles.emptyBox}>
                    <Ionicons name="shield-checkmark-outline" size={40} color="#334155" style={{ marginBottom: 12 }} />
                    <Text style={styles.emptyText}>{t.empty}</Text>
                    <Text style={styles.emptySub}>{t.emptyDesc}</Text>
                  </View>
                )}

                {getAllFilesForSelectedTrip().map((file: any) => (
                  <TouchableOpacity
                    key={file.id}
                    style={styles.fileCard}
                    activeOpacity={0.8}
                    onPress={() => handleOpenFile(file)}
                  >
                    <View style={styles.fileIconBox}>
                      <Ionicons
                        name={isImageFile(file) ? "image" : "document-text"}
                        size={24}
                        color="#F59E0B"
                      />
                    </View>
                    <View style={styles.fileInfo}>
                      <Text style={styles.fileName} numberOfLines={1}>{file.name}</Text>
                      <Text style={styles.fileType}>
                        {file.type || (isImageFile(file) ? 'IMAGE' : 'PDF')} •{' '}
                        {(() => {
                          const leg = getTicketLegForFile(file);
                          if (leg === 'return') return language === 'en' ? 'Return ticket' : 'Bilet powrotny';
                          if (leg === 'outbound') return language === 'en' ? 'Outbound ticket' : 'Bilet tam';
                          return t.uploaded;
                        })()}
                      </Text>
                    </View>
                    
                    {/* PRZYCISK DRUKOWANIA PLIKU */}
                    <TouchableOpacity
                      style={styles.fileActionBtn}
                      onPress={(e) => {
                        e?.stopPropagation?.();
                        handlePrintFile(file);
                      }}
                      activeOpacity={0.7}
                      testID={`print-file-${file.id}`}
                    >
                      <Ionicons name="print-outline" size={18} color="#38BDF8" />
                    </TouchableOpacity>

                    {/* PRZYCISK ZMIANY NAZWY (bilety z kreatora zmienia się w kreatorze) */}
                    {!file.fromTrip && (
                    <TouchableOpacity
                      style={styles.fileActionBtn}
                      onPress={(e) => {
                        e?.stopPropagation?.();
                        setTargetFile(file);
                        setNewFileName(file.name);
                        setNamingModalVisible(true);
                      }}
                      activeOpacity={0.7}
                    >
                      <Ionicons name="pencil-outline" size={18} color="#94A3B8" />
                    </TouchableOpacity>
                    )}

                    {/* PRZYCISK USUNIĘCIA */}
                    {!file.fromTrip && (
                    <TouchableOpacity
                      style={styles.fileActionBtn}
                      onPress={(e) => {
                        e?.stopPropagation?.();
                        handleDeleteFile(file.id, file.name);
                      }}
                      activeOpacity={0.7}
                    >
                      <Ionicons name="trash-outline" size={18} color="#EF4444" />
                    </TouchableOpacity>
                    )}

                    <Ionicons name="chevron-forward" size={18} color="#64748B" style={{ marginLeft: 4 }} />
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}

        </ScrollView>
      )}

      {/* MODAL NADAWANIA / EDYCJI NAZWY PLIKU */}
      <Modal
        visible={namingModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setNamingModalVisible(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          style={[
            styles.modalOverlay,
            isKeyboardVisible && {
              justifyContent: 'flex-start',
              paddingTop: Platform.OS === 'android' ? 36 : 48,
              paddingHorizontal: 16,
            }
          ]}
        >
          <View style={[
            styles.modalContent,
            isKeyboardVisible && {
              borderBottomLeftRadius: 24,
              borderBottomRightRadius: 24,
              maxHeight: Platform.OS === 'android' ? '75%' : '70%',
              paddingBottom: 20,
            }
          ]}>
            <ScrollView 
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode="none"
              contentContainerStyle={{ paddingBottom: isKeyboardVisible ? 40 : 10 }}
            >
              <View style={styles.modalHeaderRow}>
                <Text style={styles.modalTitle}>{t.nameFileTitle || 'Nazwij plik w Sejfie'}</Text>
                <TouchableOpacity onPress={() => setNamingModalVisible(false)} style={styles.modalCloseBtn}>
                  <Ionicons name="close" size={22} color="#94A3B8" />
                </TouchableOpacity>
              </View>

              <Text style={styles.modalDesc}>
                {t.nameFileDesc || 'Wprowadź czytelną nazwę, aby łatwo rozpoznać dokument w Sejfie:'}
              </Text>

              {/* SZYBKIE TAGI SUGESTII */}
              <View style={styles.quickTagsRow}>
                {[
                  t.quickTagFlight || 'Bilet lotniczy',
                  t.quickTagHotel || 'Rezerwacja hotelu',
                  t.quickTagInsurance || 'Ubezpieczenie',
                  t.quickTagBoarding || 'Karta pokładowa',
                ].map((tag) => (
                  <TouchableOpacity
                    key={tag}
                    style={styles.quickTagPill}
                    onPress={() => setNewFileName(tag)}
                    activeOpacity={0.7}
                  >
                    <Text style={styles.quickTagText}>{tag}</Text>
                  </TouchableOpacity>
                ))}
              </View>

              <View style={styles.inputContainer}>
                <Ionicons name="bookmark-outline" size={18} color="#F59E0B" style={{ marginRight: 10 }} />
                <TextInput
                  style={styles.textInput}
                  value={newFileName}
                  onChangeText={setNewFileName}
                  placeholder={t.fileNamePlaceholder || 'np. Bilet lotniczy'}
                  placeholderTextColor="#94A3B8"
                  autoFocus
                />
              </View>

              <TouchableOpacity style={styles.primaryModalBtn} onPress={handleSaveFileName} activeOpacity={0.8}>
                <Text style={styles.primaryModalBtnText}>{t.saveName || 'Zapisz nazwę'}</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.secondaryModalBtn}
                onPress={() => setNamingModalVisible(false)}
                activeOpacity={0.7}
              >
                <Text style={styles.secondaryModalBtnText}>{t.skipName || 'Zostaw oryginalną'}</Text>
              </TouchableOpacity>
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* MODAL BEZPOŚREDNIEGO PODGLĄDU PLIKU W APLIKACJI (IN-APP VIEWER) */}
      <Modal
        visible={!!previewFile}
        transparent
        animationType="fade"
        onRequestClose={closePreview}
      >
        <SafeAreaView style={styles.previewContainer}>
          {/* HEADER PODGLĄDU */}
          <View style={styles.previewHeader}>
            <TouchableOpacity onPress={closePreview} style={styles.previewCloseBtn} activeOpacity={0.7}>
              <Ionicons name="close" size={24} color="#F8FAFC" />
            </TouchableOpacity>

            <View style={styles.previewHeaderInfo}>
              <Text style={styles.previewTitle} numberOfLines={1}>{previewFile?.name}</Text>
              <Text style={styles.previewSubtitle}>
                {previewFile?.type || (isImageFile(previewFile) ? 'IMAGE' : 'PDF')} • {t.secured || 'Zabezpieczono'}
              </Text>
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <TouchableOpacity
                onPress={() => previewFile && handlePrintFile({
                  ...previewFile,
                  uri: previewFile.previewUri,
                  encryptionVersion: undefined,
                })}
                style={[styles.previewShareBtn, { marginRight: 8 }]}
                activeOpacity={0.7}
                testID="preview-print-btn"
              >
                <Ionicons name="print-outline" size={20} color="#F59E0B" />
              </TouchableOpacity>

              <TouchableOpacity
                onPress={() => previewFile && handleShareExternal(previewFile.previewUri)}
                style={styles.previewShareBtn}
                activeOpacity={0.7}
              >
                <Ionicons name="share-outline" size={20} color="#38BDF8" />
              </TouchableOpacity>
            </View>
          </View>

          {/* ZAWARTOŚĆ PLIKU */}
          <View style={styles.previewBody}>
            {isImageFile(previewFile) ? (
              <View style={{ flex: 1, width: '100%', justifyContent: 'center', alignItems: 'center' }}>
                <Image
                  source={{ uri: previewFile?.previewUri }}
                  style={styles.previewImage}
                  resizeMode="contain"
                />
                <TouchableOpacity
                  style={styles.imagePrintBtn}
                  onPress={() => previewFile && handlePrintFile({
                    ...previewFile,
                    uri: previewFile.previewUri,
                    encryptionVersion: undefined,
                  })}
                  activeOpacity={0.8}
                  testID="image-print-btn"
                >
                  <Ionicons name="print" size={18} color="#0B1120" style={{ marginRight: 8 }} />
                  <Text style={styles.imagePrintBtnText}>{t.printFileTitle || 'Drukuj ten plik'}</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.pdfDocCard}>
                <View style={styles.pdfIconBig}>
                  <Ionicons name="document-text" size={72} color="#F59E0B" />
                </View>
                <Text style={styles.pdfDocName} numberOfLines={2}>{previewFile?.name}</Text>
                <View style={styles.pdfSecurityBadge}>
                  <Ionicons name="shield-checkmark" size={14} color="#10B981" style={{ marginRight: 6 }} />
                  <Text style={styles.pdfSecurityText}>{t.pdfSecuredNotice || 'Zabezpieczony plik PDF w Sejfie Offline'}</Text>
                </View>

                <TouchableOpacity
                  style={[styles.openExternalBtn, { backgroundColor: '#38BDF8', marginBottom: 12 }]}
                  onPress={() => previewFile && handlePrintFile(previewFile)}
                  activeOpacity={0.8}
                  testID="preview-body-print-btn"
                >
                  <Ionicons name="print" size={18} color="#0B1120" style={{ marginRight: 8 }} />
                  <Text style={styles.openExternalBtnText}>{t.printFileTitle || 'Drukuj dokument / bilet'}</Text>
                </TouchableOpacity>
                
                <TouchableOpacity
                  style={styles.openExternalBtn}
                  onPress={() => previewFile && handleShareExternal(previewFile.previewUri)}
                  activeOpacity={0.8}
                >
                  <Ionicons name="open-outline" size={18} color="#0B1120" style={{ marginRight: 8 }} />
                  <Text style={styles.openExternalBtnText}>{t.openInDocViewer || 'Otwórz w przeglądarce dokumentów ➔'}</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        </SafeAreaView>
      </Modal>

      {/* MODAL AKCJI DLA OFFLINE TRAVEL BRIEFING */}
      <Modal
        visible={briefingModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setBriefingModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeaderRow}>
              <View style={styles.briefingModalTitleRow}>
                <Ionicons name="checkmark-circle" size={24} color="#10B981" style={styles.briefingSuccessIcon} />
                <Text style={styles.modalTitle}>{t.briefingSuccess || 'Dokument PDF gotowy!'}</Text>
              </View>
              <TouchableOpacity onPress={() => setBriefingModalVisible(false)} style={styles.modalCloseBtn}>
                <Ionicons name="close" size={22} color="#94A3B8" />
              </TouchableOpacity>
            </View>

            <Text style={styles.modalDesc}>
              {t.travelBriefingSubtitle || 'Jednoklikowy PDF z planem, biletami i kodami QR na wypadek braku baterii, roamingu lub kontroli na granicy.'}
            </Text>

            <View style={styles.briefingActionsList}>
              {/* OPCJA 1: Udostępnij / Wyślij */}
              <TouchableOpacity style={styles.briefingActionRow} onPress={handleShareBriefing} activeOpacity={0.8}>
                <View style={[styles.briefingActionIconBox, { backgroundColor: 'rgba(56, 189, 248, 0.15)' }]}>
                  <Ionicons name="share-social" size={20} color="#38BDF8" />
                </View>
                <View style={styles.briefingActionTextCol}>
                  <Text style={styles.briefingActionTitle}>{t.briefingShareOption || 'Udostępnij / Wyślij bliskim (PDF)'}</Text>
                  <Text style={styles.briefingActionSub}>{t.briefingShareSub || 'WhatsApp, e-mail, AirDrop lub Dysk'}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color="#64748B" />
              </TouchableOpacity>

              {/* OPCJA 2: Drukuj */}
              <TouchableOpacity style={styles.briefingActionRow} onPress={handlePrintBriefing} activeOpacity={0.8}>
                <View style={[styles.briefingActionIconBox, { backgroundColor: 'rgba(245, 158, 11, 0.15)' }]}>
                  <Ionicons name="print" size={20} color="#F59E0B" />
                </View>
                <View style={styles.briefingActionTextCol}>
                  <Text style={styles.briefingActionTitle}>{t.briefingPrintOption || 'Drukuj (AirPrint / Drukarka)'}</Text>
                  <Text style={styles.briefingActionSub}>{t.briefingPrintSub || 'Wydrukuj i schowaj do plecaka'}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color="#64748B" />
              </TouchableOpacity>

              {/* OPCJA 3: Zapisz kopię w Sejfie */}
              <TouchableOpacity style={styles.briefingActionRow} onPress={handleSaveBriefingToVault} activeOpacity={0.8}>
                <View style={[styles.briefingActionIconBox, { backgroundColor: 'rgba(16, 185, 129, 0.15)' }]}>
                  <Ionicons name="download-outline" size={20} color="#10B981" />
                </View>
                <View style={styles.briefingActionTextCol}>
                  <Text style={styles.briefingActionTitle}>{t.briefingSaveVaultOption || 'Zapisz w tej szufladce Sejfu'}</Text>
                  <Text style={styles.briefingActionSub}>{t.briefingSaveVaultSub || 'Będzie dostępny na liście plików podróży'}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color="#64748B" />
              </TouchableOpacity>

              {/* OPCJA 4: Podgląd w aplikacji */}
              <TouchableOpacity style={styles.briefingActionRow} onPress={handlePreviewBriefing} activeOpacity={0.8}>
                <View style={[styles.briefingActionIconBox, { backgroundColor: 'rgba(148, 163, 184, 0.15)' }]}>
                  <Ionicons name="eye" size={20} color="#94A3B8" />
                </View>
                <View style={styles.briefingActionTextCol}>
                  <Text style={styles.briefingActionTitle}>{t.briefingPreviewOption || 'Podgląd w aplikacji'}</Text>
                  <Text style={styles.briefingActionSub}>{t.briefingPreviewSub || 'Sprawdź wygenerowany dokument'}</Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color="#64748B" />
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={styles.secondaryModalBtn}
              onPress={() => setBriefingModalVisible(false)}
              activeOpacity={0.7}
            >
              <Text style={styles.secondaryModalBtnText}>{t.close || commonT.button_close || 'Zamknij'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0B1120' },
  header: { 
    flexDirection: 'row', 
    justifyContent: 'space-between', 
    paddingHorizontal: 20, 
    paddingVertical: 16, 
    alignItems: 'center', 
    borderBottomWidth: 1, 
    borderColor: '#1E293B', 
    backgroundColor: '#0B1120' 
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center' },
  backBtn: { 
    marginRight: 12, 
    padding: 6, 
    backgroundColor: '#1E293B', 
    borderRadius: 12, 
    borderWidth: 1, 
    borderColor: '#334155' 
  },
  title: { color: '#FFFFFF', fontSize: 20, fontWeight: '800' },
  lockBtn: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: 'rgba(239, 68, 68, 0.1)', 
    paddingHorizontal: 12, 
    paddingVertical: 8, 
    borderRadius: 10, 
    borderWidth: 1, 
    borderColor: 'rgba(239, 68, 68, 0.3)' 
  },
  lockBtnText: { color: '#F87171', fontSize: 12, fontWeight: 'bold' },
  centerBox: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  scrollContent: { padding: 20, paddingBottom: 60 },
  
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 16 },
  folderCard: { 
    width: '47%', 
    backgroundColor: '#111827', 
    borderRadius: 16, 
    padding: 20, 
    borderWidth: 1, 
    borderColor: '#1E293B', 
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  folderTitle: { color: '#F8FAFC', fontSize: 14, fontWeight: '700', textAlign: 'center', marginBottom: 4 },
  folderSub: { color: '#CBD5E1', fontSize: 11, fontWeight: '600' },
  
  tripTitleLabel: { color: '#F59E0B', fontSize: 11, fontWeight: '800', letterSpacing: 1.5, marginBottom: 4 },
  tripTitle: { color: '#FFFFFF', fontSize: 26, fontWeight: '900', marginBottom: 20 },
  
  actionButtons: { flexDirection: 'row', gap: 12, marginBottom: 26 },
  addBtn: { 
    flex: 1, 
    flexDirection: 'row', 
    backgroundColor: '#F59E0B', 
    paddingVertical: 14, 
    borderRadius: 12, 
    alignItems: 'center', 
    justifyContent: 'center', 
    shadowColor: '#F59E0B', 
    shadowOffset: { width: 0, height: 4 }, 
    shadowOpacity: 0.2, 
    shadowRadius: 8, 
    elevation: 4 
  },
  addBtnText: { color: '#0B1120', fontSize: 13, fontWeight: '800' },
  
  filesList: { gap: 12 },
  fileCard: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: '#111827', 
    borderRadius: 14, 
    padding: 14, 
    borderWidth: 1, 
    borderColor: '#1E293B' 
  },
  fileIconBox: { 
    width: 44, 
    height: 44, 
    borderRadius: 12, 
    backgroundColor: 'rgba(245, 158, 11, 0.1)', 
    justifyContent: 'center', 
    alignItems: 'center', 
    marginRight: 14 
  },
  fileInfo: { flex: 1, marginRight: 8 },
  fileName: { color: '#F8FAFC', fontSize: 15, fontWeight: '700', marginBottom: 4 },
  fileType: { color: '#94A3B8', fontSize: 12, fontWeight: '600' },
  fileActionBtn: { 
    padding: 8, 
    backgroundColor: '#1E293B', 
    borderRadius: 8, 
    marginLeft: 6,
    borderWidth: 1,
    borderColor: '#334155',
  },
  
  emptyBox: { 
    alignItems: 'center', 
    justifyContent: 'center', 
    paddingVertical: 40, 
    backgroundColor: 'rgba(255,255,255,0.02)', 
    borderRadius: 16, 
    borderWidth: 1, 
    borderColor: '#1E293B', 
    borderStyle: 'dashed' 
  },
  emptyText: { color: '#CBD5E1', fontSize: 15, fontWeight: '700', marginBottom: 8 },
  emptySub: { color: '#CBD5E1', fontSize: 13, textAlign: 'center', paddingHorizontal: 30, lineHeight: 18 },

  // Style Modala Nadawania Nazwy
  modalOverlay: { 
    flex: 1, 
    backgroundColor: 'rgba(11, 17, 32, 0.85)', 
    justifyContent: 'flex-end' 
  },
  modalContent: { 
    backgroundColor: '#111827', 
    borderTopLeftRadius: 24, 
    borderTopRightRadius: 24, 
    padding: 24, 
    maxHeight: '85%', 
    borderWidth: 1, 
    borderColor: '#1E293B' 
  },
  modalHeaderRow: { 
    flexDirection: 'row', 
    justifyContent: 'space-between', 
    alignItems: 'center', 
    marginBottom: 14 
  },
  modalTitle: { color: '#FFFFFF', fontSize: 19, fontWeight: '800' },
  modalCloseBtn: { 
    width: 32, 
    height: 32, 
    borderRadius: 16, 
    backgroundColor: '#1E293B', 
    justifyContent: 'center', 
    alignItems: 'center' 
  },
  modalDesc: { color: '#94A3B8', fontSize: 13, lineHeight: 18, marginBottom: 16 },
  quickTagsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 16 },
  quickTagPill: { 
    backgroundColor: 'rgba(56, 189, 248, 0.1)', 
    borderWidth: 1, 
    borderColor: 'rgba(56, 189, 248, 0.3)', 
    borderRadius: 16, 
    paddingHorizontal: 12, 
    paddingVertical: 6 
  },
  quickTagText: { color: '#38BDF8', fontSize: 12, fontWeight: '600' },
  inputContainer: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: '#0B1120', 
    borderWidth: 1, 
    borderColor: '#334155', 
    borderRadius: 12, 
    paddingHorizontal: 14, 
    height: 48, 
    marginBottom: 16 
  },
  textInput: { flex: 1, color: '#F8FAFC', fontSize: 14 },
  primaryModalBtn: { 
    backgroundColor: '#F59E0B', 
    height: 48, 
    borderRadius: 12, 
    justifyContent: 'center', 
    alignItems: 'center', 
    marginBottom: 10 
  },
  primaryModalBtnText: { color: '#0B1120', fontSize: 14, fontWeight: '800' },
  secondaryModalBtn: { height: 42, justifyContent: 'center', alignItems: 'center' },
  secondaryModalBtnText: { color: '#94A3B8', fontSize: 13, fontWeight: '600' },

  // Style Podglądu Pliku (In-App Viewer)
  previewContainer: { flex: 1, backgroundColor: '#060B19' },
  previewHeader: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    justifyContent: 'space-between', 
    paddingHorizontal: 16, 
    paddingVertical: 12, 
    borderBottomWidth: 1, 
    borderColor: '#1E293B', 
    backgroundColor: '#0B1120' 
  },
  previewCloseBtn: { 
    width: 38, 
    height: 38, 
    borderRadius: 19, 
    backgroundColor: '#1E293B', 
    justifyContent: 'center', 
    alignItems: 'center' 
  },
  previewHeaderInfo: { flex: 1, paddingHorizontal: 12 },
  previewTitle: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
  previewSubtitle: { color: '#94A3B8', fontSize: 11, fontWeight: '600', marginTop: 2 },
  previewShareBtn: { 
    width: 38, 
    height: 38, 
    borderRadius: 19, 
    backgroundColor: 'rgba(56, 189, 248, 0.1)', 
    borderWidth: 1, 
    borderColor: 'rgba(56, 189, 248, 0.3)', 
    justifyContent: 'center', 
    alignItems: 'center' 
  },
  previewBody: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 },
  previewImage: { width: screenWidth - 32, height: screenHeight * 0.75 },
  
  pdfDocCard: { 
    backgroundColor: '#111827', 
    borderRadius: 20, 
    padding: 32, 
    alignItems: 'center', 
    borderWidth: 1, 
    borderColor: '#1E293B', 
    width: '92%',
    maxWidth: 400,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 10,
    elevation: 6,
  },
  pdfIconBig: { marginBottom: 20 },
  pdfDocName: { color: '#FFFFFF', fontSize: 18, fontWeight: '800', textAlign: 'center', marginBottom: 12 },
  pdfSecurityBadge: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: 'rgba(16, 185, 129, 0.12)', 
    paddingHorizontal: 12, 
    paddingVertical: 6, 
    borderRadius: 8, 
    borderWidth: 1, 
    borderColor: 'rgba(16, 185, 129, 0.3)', 
    marginBottom: 24 
  },
  pdfSecurityText: { color: '#10B981', fontSize: 12, fontWeight: '600' },
  openExternalBtn: { 
    flexDirection: 'row', 
    alignItems: 'center', 
    backgroundColor: '#F59E0B', 
    paddingHorizontal: 20, 
    paddingVertical: 14, 
    borderRadius: 12, 
    shadowColor: '#F59E0B', 
    shadowOffset: { width: 0, height: 4 }, 
    shadowOpacity: 0.25, 
    shadowRadius: 8, 
    elevation: 4 
  },
  openExternalBtnText: { color: '#0B1120', fontSize: 14, fontWeight: '800' },
  imagePrintBtn: {
    position: 'absolute',
    bottom: 24,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F59E0B',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 6,
    elevation: 5,
  },
  imagePrintBtnText: {
    color: '#0B1120',
    fontSize: 13,
    fontWeight: '800',
  },

  // Style Generatora Offline Travel Briefing
  briefingBannerCard: {
    backgroundColor: '#111827',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.4)',
    padding: 16,
    marginBottom: 16,
    marginTop: 6,
    shadowColor: '#38BDF8',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
    elevation: 4,
  },
  briefingBannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  briefingIconBubble: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(56, 189, 248, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
    borderWidth: 1,
    borderColor: 'rgba(56, 189, 248, 0.3)',
  },
  briefingHeaderTextCol: {
    flex: 1,
  },
  briefingBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 2,
  },
  briefingBadgeText: {
    fontSize: 10,
    fontWeight: '900',
    color: '#38BDF8',
    letterSpacing: 0.8,
  },
  briefingDot: {
    color: '#64748B',
    marginHorizontal: 6,
    fontSize: 10,
  },
  briefingBadgeSub: {
    fontSize: 10,
    fontWeight: '700',
    color: '#94A3B8',
  },
  briefingTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#F8FAFC',
  },
  briefingDesc: {
    fontSize: 12,
    color: '#CBD5E1',
    lineHeight: 18,
    marginBottom: 14,
  },
  briefingGenerateBtn: {
    backgroundColor: '#38BDF8',
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    shadowColor: '#38BDF8',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 6,
    elevation: 3,
  },
  briefingGenerateBtnText: {
    color: '#0B1120',
    fontSize: 13,
    fontWeight: '800',
  },
  briefingModalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  briefingSuccessIcon: {
    marginRight: 8,
  },
  briefingActionsList: {
    marginVertical: 12,
  },
  briefingActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#0B1120',
    borderRadius: 14,
    padding: 12,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#1E293B',
  },
  briefingActionIconBox: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  briefingActionTextCol: {
    flex: 1,
    marginRight: 8,
  },
  briefingActionTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: '#F8FAFC',
  },
  briefingActionSub: {
    fontSize: 11,
    color: '#94A3B8',
    marginTop: 2,
  },
});