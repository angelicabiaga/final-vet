import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Dropdown } from 'react-native-element-dropdown';
import { LinearGradient } from 'expo-linear-gradient';
import {
  addTenMinutes,
  cancelAppointment,
  createAppointment,
  createOwnerPet,
  formatTime,
  getAvailableSlots,
  getOwnerAppointments,
  getPetsByOwner,
  getVeterinarians,
  rescheduleAppointment,
  todayLocal,
} from '../../../api/mobileAppointmentService';
import { supabase } from '../../../config/supabaseClient';
import { formatDateTime12h } from '../../../utils/timeFormat';
import { scrollAndFocusFirstInvalidField } from '../../shared/formValidation';
import { usePetOwnerBadgeCounts, badgeLabel } from '../../shared/usePetOwnerBadgeCounts';
import { BREEDS_BY_SPECIES, SEX_OPTIONS, SPECIES_GROUPS } from '../../../constants/petOptions';

const DATE_WINDOW_DAYS = 60;
const SPECIES_OPTIONS = [...new Set(SPECIES_GROUPS.flatMap((group) => group.options))]
  .map((value) => ({ value, label: value }));
const SEX_DROPDOWN_OPTIONS = SEX_OPTIONS.map((value) => ({ value, label: value }));
const EMPTY_FIRST_PET = { petName: '', species: '', customSpecies: '', breed: '', customBreed: '', sex: 'Unknown' };

// Same rules as the web Add Pet form: a breed is required only when the
// species has a curated breed list.
function validateFirstPet(pet) {
  const errors = {};
  const breedOptions = BREEDS_BY_SPECIES[pet.species];
  if (!pet.petName.trim()) errors.petName = 'Pet name is required.';
  if (!pet.species) errors.species = "Please select your pet's species.";
  else if (pet.species === 'Other' && !pet.customSpecies.trim()) errors.customSpecies = "Please enter your pet's species.";
  if (breedOptions && !pet.breed) errors.breed = "Please select your pet's breed.";
  else if (breedOptions && pet.breed === 'Other' && !pet.customBreed.trim()) errors.customBreed = "Please enter your pet's breed.";
  return errors;
}

const getOwnerId = (user) => user?.id || user?.user_id || user?.profile_id || '';
const pad = (value) => String(value).padStart(2, '0');
const toDateKey = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const formatDate = (value) => {
  if (!value) return '—';
  const date = new Date(`${value}T12:00:00`);
  return date.toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
};
const formatTimestamp = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return formatDateTime12h(date);
};

export default function PetOwnerAppointment({ navigation, route }) {
  const user = route?.params?.user || {};
  const ownerId = getOwnerId(user);
  const ownerName = user?.full_name || user?.fullName || user?.name || user?.username || 'Pet Owner';
  const navBadgeCounts = usePetOwnerBadgeCounts(ownerId);

  const [pets, setPets] = useState([]);
  // Only true after the owner's pets loaded without error, so a failed load
  // never shows the "add your first pet" step by mistake.
  const [petsLoaded, setPetsLoaded] = useState(false);
  const [firstPet, setFirstPet] = useState(EMPTY_FIRST_PET);
  const [firstPetErrors, setFirstPetErrors] = useState({});
  const [savingFirstPet, setSavingFirstPet] = useState(false);
  const [vets, setVets] = useState([]);
  const [slots, setSlots] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [slotLoading, setSlotLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(null);
  const [message, setMessage] = useState('');
  const [isSidebarVisible, setIsSidebarVisible] = useState(false);
  const [form, setForm] = useState({
    petId: '',
    veterinarianId: '',
    appointmentDate: todayLocal(),
    startTime: '',
    visitReason: '',
    notes: '',
  });
  const [fieldErrors, setFieldErrors] = useState({});
  const scrollViewRef = useRef(null);
  const fieldPositions = useRef({});

  useEffect(() => {
    if (!message || !message.toLowerCase().includes('successfully')) return undefined;
    const timer = setTimeout(() => setMessage(''), 4500);
    return () => clearTimeout(timer);
  }, [message]);

  const sidebarItems = [
    { key: 'dashboard', label: 'Dashboard', icon: require('../../assets/Dashboard_Icon.png'), route: 'petowner-screen' },
    { key: 'appointment', label: 'Appointment', icon: require('../../assets/Appointment_Icon.png'), route: 'PetOwnerAppointment' },
    { key: 'queue', label: 'My Queue', icon: require('../../assets/List.png'), route: 'PetOwnerQueue' },
    { key: 'pets', label: 'My Pets', icon: require('../../assets/Pets_Icon.png'), route: 'PetOwnerMyPets' },
    { key: 'messages', label: 'Messages', icon: require('../../assets/Message_Icon.png'), route: 'PetOwnerMessages' },
    { key: 'medical', label: 'Medical Records', icon: require('../../assets/Medical_Icon.png'), route: 'PetOwnerMedRec' },
    { key: 'notifications', label: 'Notifications', icon: require('../../assets/Bell_Icon.png'), route: 'PetOwnerNotif' },
    { key: 'profile', label: 'Profile', icon: require('../../assets/Profile.png'), route: 'PetOwnerProfile' },
  ];

  const handleSidebarPress = (item) => {
    setIsSidebarVisible(false);
    navigation.navigate(item.route, { user });
  };

  const dateOptions = useMemo(() => {
    const base = new Date();
    return Array.from({ length: DATE_WINDOW_DAYS }, (_, index) => {
      const date = new Date(base.getFullYear(), base.getMonth(), base.getDate() + index);
      const value = toDateKey(date);
      return {
        value,
        label: date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }),
      };
    });
  }, []);

  const selectedPet = pets.find((item) => String(item.id) === String(form.petId));
  const selectedVet = vets.find((item) => String(item.id) === String(form.veterinarianId));

  const loadData = useCallback(async () => {
    if (!ownerId) {
      setMessage('Unable to identify the logged-in pet owner. Please sign in again.');
      setLoading(false);
      return;
    }
    try {
      setLoading(true);
      const [petRows, vetRows, appointmentRows] = await Promise.all([
        getPetsByOwner(ownerId),
        getVeterinarians(),
        getOwnerAppointments(ownerId),
      ]);
      setPets(petRows);
      setPetsLoaded(true);
      setVets(vetRows);
      setAppointments(appointmentRows);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setLoading(false);
    }
  }, [ownerId]);

  useFocusEffect(useCallback(() => { loadData(); }, [loadData]));

  useEffect(() => {
    if (!ownerId) return undefined;
    const channel = supabase
      .channel(`mobile-owner-appointments-${ownerId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'appointments', filter: `owner_id=eq.${ownerId}` },
        async () => {
          try {
            const rows = await getOwnerAppointments(ownerId);
            setAppointments(rows);
            if (form.veterinarianId && form.appointmentDate) {
              const available = await getAvailableSlots(form.veterinarianId, form.appointmentDate, editing?.id || null);
              setSlots(available);
            }
          } catch (error) {
            console.log('Appointment realtime refresh failed:', error);
          }
        }
      )
      .subscribe();

    return () => { supabase.removeChannel(channel); };
  }, [ownerId, form.veterinarianId, form.appointmentDate, editing?.id]);

  useEffect(() => {
    let active = true;
    async function loadSlots() {
      setForm((current) => ({ ...current, startTime: '' }));
      if (!form.veterinarianId || !form.appointmentDate) {
        setSlots([]);
        return;
      }
      try {
        setSlotLoading(true);
        const rows = await getAvailableSlots(form.veterinarianId, form.appointmentDate, editing?.id || null);
        if (active) setSlots(rows);
      } catch (error) {
        if (active) setMessage(error.message);
      } finally {
        if (active) setSlotLoading(false);
      }
    }
    loadSlots();
    return () => { active = false; };
  }, [form.veterinarianId, form.appointmentDate, editing?.id]);

  // A new owner (no pets yet) must add one before the booking form appears.
  const needsFirstPet = petsLoaded && !pets.length && !editing;
  const firstPetBreedOptions = BREEDS_BY_SPECIES[firstPet.species] || null;

  const updateFirstPet = (patch) => {
    setFirstPet((current) => ({ ...current, ...patch }));
    setFirstPetErrors((current) => {
      const cleared = { ...current };
      Object.keys(patch).forEach((key) => { delete cleared[key]; });
      return cleared;
    });
  };

  const saveFirstPet = async () => {
    const errors = validateFirstPet(firstPet);
    setFirstPetErrors(errors);
    if (Object.keys(errors).length) return;
    try {
      setSavingFirstPet(true);
      setMessage('');
      const newPet = await createOwnerPet(ownerId, {
        petName: firstPet.petName,
        species: firstPet.species === 'Other' ? firstPet.customSpecies : firstPet.species,
        breed: firstPet.breed === 'Other' ? firstPet.customBreed : firstPet.breed,
        sex: firstPet.sex,
      });
      setPets([newPet]);
      setForm((current) => ({ ...current, petId: newPet.id }));
      setFirstPet(EMPTY_FIRST_PET);
      setMessage(`${newPet.pet_name} was added successfully. Now choose a veterinarian, date, and time.`);
      scrollViewRef.current?.scrollTo?.({ y: 0, animated: true });
    } catch (error) {
      setMessage(error.message);
    } finally {
      setSavingFirstPet(false);
    }
  };

  const resetForm = () => {
    setEditing(null);
    setForm({ petId: '', veterinarianId: '', appointmentDate: todayLocal(), startTime: '', visitReason: '', notes: '' });
    setSlots([]);
    setFieldErrors({});
  };

  const saveAppointment = async () => {
    const errors = {};
    if (!form.petId) errors.petId = 'Select your registered pet.';
    if (!form.veterinarianId) errors.veterinarianId = 'Select a veterinarian.';
    if (!form.appointmentDate) errors.appointmentDate = 'Select an appointment date.';
    if (!form.startTime) errors.startTime = 'Select an available time.';

    setFieldErrors(errors);

    if (Object.keys(errors).length > 0) {
      scrollAndFocusFirstInvalidField({ scrollViewRef, fieldPositions, fieldRefs: {}, errors });
      return;
    }

    try {
      setMessage('');
      setSaving(true);
      const payload = { ...form, ownerId, createdBy: ownerId };
      if (editing) {
        await rescheduleAppointment(editing.id, payload, ownerId, ownerId);
        setMessage('Appointment rescheduled successfully.');
      } else {
        await createAppointment(payload);
        setMessage('Appointment booked successfully.');
      }
      resetForm();
      setAppointments(await getOwnerAppointments(ownerId));
    } catch (error) {
      setMessage(error.message);
    } finally {
      setSaving(false);
    }
  };

  const startReschedule = (appointment) => {
    setEditing(appointment);
    setForm({
      petId: appointment.pet_id,
      veterinarianId: appointment.veterinarian_id,
      appointmentDate: appointment.appointment_date,
      startTime: appointment.start_time?.slice(0, 5) || '',
      visitReason: appointment.visit_reason || '',
      notes: appointment.notes || '',
    });
    setFieldErrors({});
  };

  const confirmCancel = (appointment) => {
    Alert.alert('Cancel Appointment', `Cancel ${appointment.pet?.pet_name || 'this appointment'} on ${formatDate(appointment.appointment_date)}?`, [
      { text: 'Keep Appointment', style: 'cancel' },
      {
        text: 'Cancel Appointment',
        style: 'destructive',
        onPress: async () => {
          try {
            await cancelAppointment(appointment.id, ownerId);
            if (editing?.id === appointment.id) resetForm();
            setAppointments(await getOwnerAppointments(ownerId));
            setMessage('Appointment cancelled successfully.');
          } catch (error) {
            setMessage(error.message);
          }
        },
      },
    ]);
  };

  if (loading) {
    return <SafeAreaView style={styles.loading}><ActivityIndicator size="large" /><Text style={styles.loadingText}>Loading appointments...</Text></SafeAreaView>;
  }

  return (
    <LinearGradient colors={['#f7fbfc', '#eef7f8', '#ffffff']} style={styles.background}>
      <SafeAreaView style={styles.safe}>
        {!!message && (
          <View style={styles.stickyNoticeWrap} pointerEvents="box-none">
            <View style={[styles.stickyNotice, message.toLowerCase().includes('successfully') ? styles.stickyNoticeSuccess : styles.stickyNoticeError]}>
              <View style={styles.stickyNoticeIcon}>
                <Text style={styles.stickyNoticeIconText}>{message.toLowerCase().includes('successfully') ? '✓' : '!'}</Text>
              </View>
              <Text style={styles.stickyNoticeText}>{message}</Text>
              <TouchableOpacity style={styles.stickyNoticeClose} onPress={() => setMessage('')} activeOpacity={0.8}>
                <Text style={styles.stickyNoticeCloseText}>×</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
        <LinearGradient
          colors={['#63B6C5', '#63B6C5', '#63B6C5']}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.headerBar}
        >
          <LinearGradient
            colors={['#1f4e66', '#2f6f86', '#447C99', '#5f9eb4']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.headerTopBand}
          >
            <View style={styles.headerTopRow}>
              <TouchableOpacity
                style={styles.brandSection}
                onPress={() => navigation.navigate('petowner-screen', { user })}
                activeOpacity={0.85}
              >
                <View style={styles.logoWrap}>
                  <Image source={require('../../assets/paw1.png')} style={styles.headerLogo} resizeMode="contain" />
                </View>
                <View style={styles.brandBlock}>
                  <Text style={styles.headerTitle}>PawCruz</Text>
                  <Text style={styles.headerSubtitle}>Pet Owner Appointment</Text>
                </View>
              </TouchableOpacity>

              <View style={styles.headerActions}>
                <TouchableOpacity
                  style={styles.notifButton}
                  onPress={() => navigation.navigate('PetOwnerNotif', { user })}
                  activeOpacity={0.85}
                >
                  <View style={styles.notifBadge} />
                  <Image source={require('../../assets/Bell_Icon.png')} style={styles.notifIcon} resizeMode="contain" />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.profileButton}
                  onPress={() => navigation.navigate('PetOwnerProfile', { user })}
                  activeOpacity={0.85}
                >
                  <Image source={require('../../assets/Profile.png')} style={styles.profileIcon} resizeMode="contain" />
                </TouchableOpacity>
              </View>
            </View>
          </LinearGradient>

          <View style={styles.headerBottomRow}>
            <TouchableOpacity
              style={[styles.menuTriggerButton, isSidebarVisible && styles.menuTriggerButtonActive]}
              onPress={() => setIsSidebarVisible((current) => !current)}
              activeOpacity={0.85}
            >
              <Image source={require('../../assets/List.png')} style={styles.menuTriggerIcon} resizeMode="contain" />
            </TouchableOpacity>
            <View style={styles.ownerSummary}>
              <Text style={styles.headerCaption}>Welcome</Text>
              <Text style={styles.ownerName}>{ownerName}</Text>
            </View>
          </View>

          {isSidebarVisible ? (
            <View style={styles.headerMenuPanel}>
              {sidebarItems.map((item) => {
                const active = item.key === 'appointment';
                const badgeKey = item.key === 'appointment' ? 'appointments' : item.key === 'queue' ? 'queue' : item.key === 'messages' ? 'messages' : null;
                const badgeCount = badgeKey ? (navBadgeCounts[badgeKey] || 0) : 0;
                return (
                  <TouchableOpacity
                    key={item.key}
                    style={[styles.headerMenuItem, active && styles.headerMenuItemActive]}
                    onPress={() => handleSidebarPress(item)}
                    activeOpacity={0.88}
                  >
                    <View style={[styles.headerMenuItemIconWrap, active && styles.headerMenuItemIconWrapActive]}>
                      <Image source={item.icon} style={styles.headerMenuItemIcon} resizeMode="contain" />
                      {badgeCount > 0 ? (
                        <View style={styles.menuBadge}>
                          <Text style={styles.menuBadgeText}>{badgeLabel(badgeCount)}</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.headerMenuItemLabel}>{item.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : null}
        </LinearGradient>

        <ScrollView ref={scrollViewRef} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
          <LinearGradient colors={['#63B6C5', '#63B6C5', '#63B6C5']} style={styles.heroCard}>
            <Text style={styles.eyebrow}>GENERAL CONSULTATION</Text>
            <Text style={styles.title}>{editing ? 'Reschedule Appointment' : 'Book an Appointment'}</Text>
            <Text style={styles.subtitle}>
              {needsFirstPet
                ? 'Step 1 of 2: add your pet. Then choose a veterinarian, date, and an available 10-minute slot.'
                : 'One form only. Choose your registered pet, veterinarian, date, and an available 10-minute slot.'}
            </Text>
          </LinearGradient>

          {needsFirstPet ? (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Add your pet first</Text>
            <Text style={styles.sectionCaption}>
              You need at least one pet on your account before you can book an appointment. You can add more details about your pet later.
            </Text>

            <FieldLabel text="Pet Name" />
            <TextInput
              style={[styles.input, firstPetErrors.petName && styles.dropdownInvalid]}
              value={firstPet.petName}
              onChangeText={(value) => updateFirstPet({ petName: value })}
              placeholder="Enter pet name"
              maxLength={60}
            />
            {!!firstPetErrors.petName && <Text style={styles.fieldErrorText}>{firstPetErrors.petName}</Text>}

            <FieldLabel text="Species" />
            <Dropdown
              style={[styles.dropdown, firstPetErrors.species && styles.dropdownInvalid]}
              data={SPECIES_OPTIONS}
              search
              searchPlaceholder="Search species"
              labelField="label" valueField="value" value={firstPet.species}
              placeholder="Select species"
              onChange={(item) => updateFirstPet({ species: item.value, customSpecies: '', breed: '', customBreed: '' })}
            />
            {!!firstPetErrors.species && <Text style={styles.fieldErrorText}>{firstPetErrors.species}</Text>}

            {firstPet.species === 'Other' ? (
              <>
                <FieldLabel text="Specify Species" />
                <TextInput
                  style={[styles.input, firstPetErrors.customSpecies && styles.dropdownInvalid]}
                  value={firstPet.customSpecies}
                  onChangeText={(value) => updateFirstPet({ customSpecies: value })}
                  placeholder="Enter species"
                  maxLength={60}
                />
                {!!firstPetErrors.customSpecies && <Text style={styles.fieldErrorText}>{firstPetErrors.customSpecies}</Text>}
              </>
            ) : null}

            {firstPetBreedOptions ? (
              <>
                <FieldLabel text="Breed" />
                <Dropdown
                  style={[styles.dropdown, firstPetErrors.breed && styles.dropdownInvalid]}
                  data={[...firstPetBreedOptions, 'Other'].map((value) => ({ value, label: value }))}
                  search
                  searchPlaceholder="Search breed"
                  labelField="label" valueField="value" value={firstPet.breed}
                  placeholder="Select breed"
                  onChange={(item) => updateFirstPet({ breed: item.value, customBreed: '' })}
                />
                {!!firstPetErrors.breed && <Text style={styles.fieldErrorText}>{firstPetErrors.breed}</Text>}
                {firstPet.breed === 'Other' ? (
                  <>
                    <FieldLabel text="Specify Breed" />
                    <TextInput
                      style={[styles.input, firstPetErrors.customBreed && styles.dropdownInvalid]}
                      value={firstPet.customBreed}
                      onChangeText={(value) => updateFirstPet({ customBreed: value })}
                      placeholder="Enter breed"
                      maxLength={60}
                    />
                    {!!firstPetErrors.customBreed && <Text style={styles.fieldErrorText}>{firstPetErrors.customBreed}</Text>}
                  </>
                ) : null}
              </>
            ) : firstPet.species ? (
              <>
                <FieldLabel text="Breed" optional />
                <TextInput
                  style={styles.input}
                  value={firstPet.breed}
                  onChangeText={(value) => updateFirstPet({ breed: value })}
                  placeholder="Enter breed"
                  maxLength={60}
                />
              </>
            ) : null}

            <FieldLabel text="Sex" />
            <Dropdown
              style={styles.dropdown}
              data={SEX_DROPDOWN_OPTIONS}
              labelField="label" valueField="value" value={firstPet.sex}
              placeholder="Select sex"
              onChange={(item) => updateFirstPet({ sex: item.value })}
            />

            <View style={styles.actionRow}>
              <TouchableOpacity style={styles.primaryButton} disabled={savingFirstPet} onPress={saveFirstPet}>
                <Text style={styles.primaryText}>{savingFirstPet ? 'Saving...' : 'Save Pet and Continue'}</Text>
              </TouchableOpacity>
            </View>
          </View>
          ) : (<>

          <View style={styles.card}>
            <View onLayout={(e) => { fieldPositions.current.petId = e.nativeEvent.layout.y; }}>
              <FieldLabel text="Pet" />
              <Dropdown
                style={[styles.dropdown, fieldErrors.petId && styles.dropdownInvalid]}
                data={pets.map((pet) => ({ value: pet.id, label: `${pet.pet_name} — ${pet.species}${pet.breed ? ` / ${pet.breed}` : ''}` }))}
                labelField="label" valueField="value" value={form.petId}
                placeholder={pets.length ? 'Select your registered pet' : 'No registered pets found'}
                onChange={(item) => { setForm((current) => ({ ...current, petId: item.value })); if (fieldErrors.petId) setFieldErrors((current) => ({ ...current, petId: '' })); }}
              />
              {!!fieldErrors.petId && <Text style={styles.fieldErrorText}>{fieldErrors.petId}</Text>}
            </View>

            <View onLayout={(e) => { fieldPositions.current.veterinarianId = e.nativeEvent.layout.y; }}>
              <FieldLabel text="Veterinarian" />
              <Dropdown
                style={[styles.dropdown, fieldErrors.veterinarianId && styles.dropdownInvalid]}
                data={vets.map((vet) => ({ value: vet.id, label: vet.full_name }))}
                labelField="label" valueField="value" value={form.veterinarianId}
                placeholder="Select veterinarian"
                onChange={(item) => { setForm((current) => ({ ...current, veterinarianId: item.value })); if (fieldErrors.veterinarianId) setFieldErrors((current) => ({ ...current, veterinarianId: '' })); }}
              />
              {!!fieldErrors.veterinarianId && <Text style={styles.fieldErrorText}>{fieldErrors.veterinarianId}</Text>}
            </View>

            <View onLayout={(e) => { fieldPositions.current.appointmentDate = e.nativeEvent.layout.y; }}>
              <FieldLabel text="Appointment Date" />
              <Dropdown
                style={[styles.dropdown, fieldErrors.appointmentDate && styles.dropdownInvalid]}
                data={dateOptions}
                labelField="label" valueField="value" value={form.appointmentDate}
                placeholder="Select date"
                onChange={(item) => { setForm((current) => ({ ...current, appointmentDate: item.value })); if (fieldErrors.appointmentDate) setFieldErrors((current) => ({ ...current, appointmentDate: '' })); }}
              />
              {!!fieldErrors.appointmentDate && <Text style={styles.fieldErrorText}>{fieldErrors.appointmentDate}</Text>}
            </View>

            <View onLayout={(e) => { fieldPositions.current.startTime = e.nativeEvent.layout.y; }}>
              <FieldLabel text="Available Time" />
              <Dropdown
              style={[styles.dropdown, fieldErrors.startTime && styles.dropdownInvalid]}
              data={slots.map((slot) => ({ value: slot, label: `${formatTime(slot)} – ${formatTime(addTenMinutes(slot))}` }))}
              labelField="label" valueField="value" value={form.startTime}
              placeholder={slotLoading ? 'Loading available times...' : slots.length ? 'Select available time' : 'No available slots'}
              disable={slotLoading || !form.veterinarianId || !slots.length}
              onChange={(item) => { setForm((current) => ({ ...current, startTime: item.value })); if (fieldErrors.startTime) setFieldErrors((current) => ({ ...current, startTime: '' })); }}
              />
              {!!fieldErrors.startTime && <Text style={styles.fieldErrorText}>{fieldErrors.startTime}</Text>}
            </View>

            <FieldLabel text="Notes" optional />
            <TextInput style={[styles.input, styles.notes]} value={form.notes} onChangeText={(value) => setForm((current) => ({ ...current, notes: value }))} placeholder="Additional information for the clinic" multiline maxLength={500} />
          </View>

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>Appointment Summary</Text>
            <SummaryRow label="Pet" value={selectedPet ? `${selectedPet.pet_name} (${selectedPet.species})` : 'Not selected'} />
            <SummaryRow label="Pet Owner" value={ownerName} />
            <SummaryRow label="Veterinarian" value={selectedVet?.full_name || 'Not selected'} />
            <SummaryRow label="Date" value={form.appointmentDate ? formatDate(form.appointmentDate) : 'Not selected'} />
            <SummaryRow label="Start Time" value={form.startTime ? formatTime(form.startTime) : 'Not selected'} />
            <SummaryRow label="End Time" value={form.startTime ? formatTime(addTenMinutes(form.startTime)) : 'Not selected'} />
            <SummaryRow label="Appointment Source" value="Online" />
            <SummaryRow label="Consultation Type" value="General Consultation" />
            <SummaryRow label="Status" value="Confirmed" />
            <View style={styles.actionRow}>
              {editing && <TouchableOpacity style={styles.secondaryButton} onPress={resetForm}><Text style={styles.secondaryText}>Cancel Reschedule</Text></TouchableOpacity>}
              <TouchableOpacity style={styles.primaryButton} disabled={saving} onPress={saveAppointment}>
                <Text style={styles.primaryText}>{saving ? 'Saving...' : editing ? 'Save New Schedule' : 'Book Appointment'}</Text>
              </TouchableOpacity>
            </View>
          </View>
          </>)}

          <View style={styles.card}>
            <Text style={styles.sectionTitle}>My Appointments</Text>
            <Text style={styles.sectionCaption}>View, reschedule, or cancel eligible appointments.</Text>
            {!appointments.length ? <Text style={styles.empty}>No appointments found.</Text> : appointments.map((item) => (
              <View key={item.id} style={styles.appointmentCard}>
                <View style={styles.appointmentTop}>
                  <Text style={styles.petName}>{item.pet?.pet_name || 'Pet'}</Text>
                  <Text style={[styles.status, item.status === 'Cancelled' && styles.statusCancelled, item.status === 'Completed' && styles.statusCompleted]}>{item.status}</Text>
                </View>
                <SummaryRow label="Pet Owner" value={item.owner?.full_name || ownerName} compact />
                <SummaryRow label="Veterinarian" value={item.veterinarian?.full_name || '—'} compact />
                <SummaryRow label="Date" value={formatDate(item.appointment_date)} compact />
                <SummaryRow label="Start Time" value={formatTime(item.start_time)} compact />
                <SummaryRow label="End Time" value={formatTime(item.end_time)} compact />
                <SummaryRow label="Appointment Source" value={item.appointment_source || 'Online'} compact />
                <SummaryRow label="Consultation Type" value={item.consultation_type || 'General Consultation'} compact />
                <SummaryRow label="Visit Reason" value={item.visit_reason || '—'} compact />
                <SummaryRow label="Notes" value={item.notes || '—'} compact />
                <SummaryRow label="Created By" value={item.creator?.full_name || item.creator?.username || (String(item.created_by) === String(ownerId) ? ownerName : item.created_by || '—')} compact />
                <SummaryRow label="Created Date" value={formatTimestamp(item.created_at)} compact />
                <SummaryRow label="Updated Date" value={formatTimestamp(item.updated_at)} compact />
                {item.status === 'Confirmed' && (
                  <View style={styles.actionRow}>
                    <TouchableOpacity style={styles.secondaryButton} onPress={() => startReschedule(item)}><Text style={styles.secondaryText}>Reschedule</Text></TouchableOpacity>
                    <TouchableOpacity style={styles.cancelButton} onPress={() => confirmCancel(item)}><Text style={styles.cancelText}>Cancel</Text></TouchableOpacity>
                  </View>
                )}
              </View>
            ))}
          </View>
        </ScrollView>
      </SafeAreaView>
    </LinearGradient>
  );
}

function FieldLabel({ text, optional = false }) {
  return <Text style={styles.label}>{text}{optional ? <Text style={styles.optional}> (optional)</Text> : null}</Text>;
}

function SummaryRow({ label, value, compact = false }) {
  return <View style={[styles.summaryRow, compact && styles.summaryCompact]}><Text style={styles.summaryLabel}>{label}</Text><Text style={styles.summaryValue}>{value}</Text></View>;
}

const styles = StyleSheet.create({
  background: { flex: 1, backgroundColor: '#f7fbfc' },
  safe: { flex: 1, backgroundColor: 'transparent' },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: '#f7fbfc' },
  loadingText: { marginTop: 10, color: '#5d7b91', fontSize: 14 },

  headerBar: {
    marginHorizontal: 0,
    marginTop: 0,
    marginBottom: 16,
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 20,
    borderBottomLeftRadius: 30,
    borderBottomRightRadius: 30,
    shadowColor: '#447C99',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.22,
    shadowRadius: 16,
    elevation: 8,
  },
  headerTopBand: {
    marginHorizontal: -22,
    marginTop: -18,
    paddingHorizontal: 22,
    paddingTop: 18,
    paddingBottom: 16,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(230, 246, 250, 0.24)',
  },
  headerTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  brandSection: { flexDirection: 'row', alignItems: 'center', flex: 1, marginRight: 12 },
  logoWrap: { width: 64, height: 64, justifyContent: 'center', alignItems: 'center', marginRight: 12 },
  headerLogo: { width: 48, height: 48 },
  brandBlock: { flex: 1 },
  headerTitle: { fontSize: 28, fontWeight: '900', color: '#ffffff' },
  headerSubtitle: { fontSize: 12, fontWeight: '700', color: '#c3ddee', marginTop: 3 },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  notifButton: {
    width: 46, height: 46, borderRadius: 15,
    backgroundColor: 'rgba(68, 124, 153, 0.42)',
    borderWidth: 1, borderColor: 'rgba(222, 242, 247, 0.34)',
    justifyContent: 'center', alignItems: 'center', position: 'relative',
  },
  notifBadge: {
    position: 'absolute', top: 11, right: 12, width: 9, height: 9, borderRadius: 4.5,
    backgroundColor: '#f47c6b', borderWidth: 2, borderColor: '#447C99',
  },
  notifIcon: { width: 21, height: 21, tintColor: '#ffffff' },
  profileButton: {
    width: 46, height: 46, borderRadius: 15,
    backgroundColor: 'rgba(68, 124, 153, 0.42)',
    borderWidth: 1, borderColor: 'rgba(222, 242, 247, 0.34)',
    justifyContent: 'center', alignItems: 'center', marginLeft: 10, overflow: 'hidden',
  },
  profileIcon: { width: 20, height: 20, tintColor: '#ffffff' },
  headerBottomRow: {
    marginTop: 14, paddingTop: 0, borderTopWidth: 0,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
  },
  ownerSummary: { flex: 1, alignItems: 'flex-end', marginLeft: 12 },
  headerCaption: { fontSize: 12, color: '#b8d4e5', fontWeight: '700', textAlign: 'right' },
  ownerName: { fontSize: 18, fontWeight: '800', color: '#ffffff', marginTop: 4, textAlign: 'right' },
  menuTriggerButton: {
    width: 58, height: 58, borderRadius: 18,
    backgroundColor: 'rgba(68, 124, 153, 0.36)',
    borderWidth: 1, borderColor: 'rgba(222, 242, 247, 0.3)',
    justifyContent: 'center', alignItems: 'center',
  },
  menuTriggerButtonActive: { backgroundColor: 'rgba(68, 124, 153, 0.58)' },
  menuTriggerIcon: { width: 30, height: 30, tintColor: '#ffffff' },
  headerMenuPanel: {
    marginTop: 14, width: '100%', padding: 14, borderRadius: 28,
    backgroundColor: 'rgba(68, 124, 153, 0.98)',
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)', alignSelf: 'stretch',
  },
  headerMenuItem: {
    minHeight: 58, borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.22)',
    flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, marginBottom: 12,
  },
  headerMenuItemActive: { backgroundColor: 'rgba(255,255,255,0.34)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.30)' },
  headerMenuItemIconWrap: {
    width: 34, height: 34, borderRadius: 12, backgroundColor: 'rgba(68, 124, 153, 0.42)',
    justifyContent: 'center', alignItems: 'center', marginRight: 14,
  },
  headerMenuItemIconWrapActive: { backgroundColor: 'rgba(38,96,126,0.82)' },
  headerMenuItemIcon: { width: 20, height: 20, tintColor: '#ffffff' },
  headerMenuItemLabel: { flex: 1, fontSize: 14, fontWeight: '800', color: '#ffffff' },
  menuBadge: {
    position: 'absolute', top: -4, right: -4, minWidth: 17, height: 17, paddingHorizontal: 3,
    borderRadius: 9, backgroundColor: '#e53935', justifyContent: 'center', alignItems: 'center',
    borderWidth: 1.5, borderColor: '#ffffff',
  },
  menuBadgeText: { color: '#ffffff', fontSize: 10, fontWeight: '800', lineHeight: 12 },

  content: { paddingHorizontal: 18, paddingTop: 8, paddingBottom: 120 },
  heroCard: {
    borderRadius: 28, paddingHorizontal: 20, paddingVertical: 22, marginBottom: 18,
    shadowColor: '#5b84a3', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.18, shadowRadius: 16, elevation: 8,
  },
  eyebrow: { color: '#e8f5f8', fontSize: 12, fontWeight: '800', letterSpacing: 0.8, marginBottom: 5 },
  title: { color: '#ffffff', fontSize: 26, fontWeight: '800', marginBottom: 8, lineHeight: 32 },
  subtitle: { color: '#edf7fc', fontSize: 14, lineHeight: 21, fontWeight: '500', maxWidth: '95%' },
  stickyNoticeWrap: {
    position: 'absolute',
    top: 12,
    left: 14,
    right: 14,
    zIndex: 9999,
    elevation: 30,
  },
  stickyNotice: {
    minHeight: 58,
    borderRadius: 18,
    paddingLeft: 12,
    paddingRight: 8,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    shadowColor: '#14384a',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 12,
    elevation: 18,
  },
  stickyNoticeSuccess: { backgroundColor: '#effbf4', borderColor: '#b9e8ca' },
  stickyNoticeError: { backgroundColor: '#fff4f4', borderColor: '#f0c5c5' },
  stickyNoticeIcon: {
    width: 34, height: 34, borderRadius: 17, backgroundColor: '#447C99',
    alignItems: 'center', justifyContent: 'center', marginRight: 10,
  },
  stickyNoticeIconText: { color: '#ffffff', fontSize: 20, fontWeight: '900', lineHeight: 22 },
  stickyNoticeText: { flex: 1, color: '#24566d', fontSize: 13, lineHeight: 18, fontWeight: '800' },
  stickyNoticeClose: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', marginLeft: 4 },
  stickyNoticeCloseText: { color: '#5e7886', fontSize: 26, fontWeight: '500', lineHeight: 28 },
  card: {
    backgroundColor: '#fcfeff', borderRadius: 28, padding: 18,
    borderWidth: 1, borderColor: '#edf7fd', marginBottom: 20,
    shadowColor: '#63B6C5', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.15, shadowRadius: 18, elevation: 6,
  },
  label: { color: '#24566d', fontSize: 14, fontWeight: '800', marginBottom: 7, marginTop: 12 },
  optional: { color: '#78909b', fontWeight: '600' },
  dropdown: { minHeight: 52, borderWidth: 1, borderColor: '#cee2e9', borderRadius: 16, paddingHorizontal: 14, backgroundColor: '#fbfdfe' },
  dropdownInvalid: { borderColor: '#d9534f', borderWidth: 1.5 },
  fieldErrorText: { color: '#a51d2d', fontSize: 12, fontWeight: '700', marginTop: 4 },
  input: { minHeight: 52, borderWidth: 1, borderColor: '#cee2e9', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 11, color: '#294b5d', backgroundColor: '#fbfdfe', fontWeight: '600', fontSize: 14 },
  notes: { minHeight: 96, textAlignVertical: 'top' },
  sectionTitle: { color: '#24566d', fontSize: 20, fontWeight: '900', marginBottom: 5 },
  sectionCaption: { color: '#5d7b91', fontSize: 12, fontWeight: '600', marginBottom: 12 },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 14, paddingVertical: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#e2ecef' },
  summaryCompact: { paddingVertical: 5 },
  summaryLabel: { color: '#78909b', fontSize: 12, fontWeight: '600', flex: 0.42 },
  summaryValue: { color: '#365f72', fontSize: 12, fontWeight: '800', textAlign: 'right', flex: 0.58 },
  actionRow: { flexDirection: 'row', gap: 10, marginTop: 16 },
  primaryButton: { flex: 1, backgroundColor: '#447C99', paddingVertical: 14, borderRadius: 16, alignItems: 'center' },
  primaryText: { color: '#fff', fontWeight: '900' },
  secondaryButton: { flex: 1, borderWidth: 1, borderColor: '#c6e5ed', paddingVertical: 12, borderRadius: 16, alignItems: 'center', backgroundColor: '#edf6f8' },
  secondaryText: { color: '#447C99', fontWeight: '900' },
  cancelButton: { flex: 1, borderWidth: 1, borderColor: '#e4a6a6', paddingVertical: 12, borderRadius: 16, alignItems: 'center', backgroundColor: '#fff8f8' },
  cancelText: { color: '#b54b4b', fontWeight: '800' },
  empty: { color: '#758b94', textAlign: 'center', paddingVertical: 24 },
  appointmentCard: { marginTop: 12, borderWidth: 1, borderColor: '#dceef8', borderRadius: 20, padding: 14, backgroundColor: '#fcfeff' },
  appointmentTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  petName: { color: '#24566d', fontSize: 16, fontWeight: '900' },
  status: { backgroundColor: '#def4e6', color: '#26704a', fontWeight: '800', fontSize: 11, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999 },
  statusCancelled: { backgroundColor: '#fde8e8', color: '#a74646' },
  statusCompleted: { backgroundColor: '#e8eefc', color: '#4567a6' },
});
