import React, { useEffect, useRef, useState } from 'react';
import {
  ActionSheetIOS,
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { LinearGradient } from 'expo-linear-gradient';
import { styles } from '../../styles/PetOwnerProfileDesign';
import CustomModal from '../../../components/CustomModal';
import { scrollAndFocusFirstInvalidField } from '../../shared/formValidation';
import { isValidPhMobile, INVALID_PH_MOBILE_MESSAGE, sanitizePhoneInput } from '../../../utils/validators';
import { getProfilePhotoUrl, uploadProfilePhoto } from '../../../api/profileService';

const DEFAULT_PROFILE_IMAGE = require('../../assets/Profile.png');
const PROFILE_UPDATED_TOAST = {
  title: 'Profile Updated',
  text: 'Your profile changes were saved successfully.',
};
const PHOTO_UPDATED_TOAST = {
  title: 'Photo Updated',
  text: 'Your new profile photo was saved.',
};

const splitFullName = (value) => {
  const trimmedValue = (value || '').trim();

  if (!trimmedValue) {
    return { firstName: '', lastName: '' };
  }

  const parts = trimmedValue.split(/\s+/);

  return {
    firstName: parts[0] || '',
    lastName: parts.slice(1).join(' '),
  };
};

const buildProfileFromUser = (user) => {
  const resolvedName = user?.fullName || user?.name || '';
  const { firstName, lastName } = splitFullName(resolvedName);

  return {
    username:
      user?.username ||
      user?.name ||
      user?.fullName ||
      'Pet Owner',
    firstName,
    lastName,
    fullName: resolvedName,
    email:
      user?.email ||
      user?.gmail ||
      user?.accountEmail ||
      user?.userEmail ||
      '',
    contact: user?.contact || user?.phone || '',
    emergencyContact: user?.emergencyContact || '',
    address: user?.address || '',
    age: String(user?.age || ''),
    // avatar_url is the saved photo (shared with the web app).
    profileImageUri: user?.avatar_url || user?.profileImageUri || user?.avatar || '',
  };
};

const PetOwnerProfile = ({ navigation, route }) => {
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [showSaveConfirm, setShowSaveConfirm] = useState(false);
  const [showProfileToast, setShowProfileToast] = useState(false);
  const [toastContent, setToastContent] = useState(PROFILE_UPDATED_TOAST);
  const [showPhotoOptions, setShowPhotoOptions] = useState(false);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [showRequiredFieldsModal, setShowRequiredFieldsModal] = useState(false);
  const [fieldErrors, setFieldErrors] = useState({});
  const scrollViewRef = useRef(null);
  const fieldPositions = useRef({});
  const fieldRefs = useRef({});

  const loggedInUser = route?.params?.user;

  const [profileData, setProfileData] = useState(buildProfileFromUser(loggedInUser));

  const [draftProfile, setDraftProfile] = useState(profileData);
  const isEditingRef = useRef(false);
  isEditingRef.current = isEditing;
  const currentUser = { ...(loggedInUser || {}), ...profileData };
  const profileImageUri = currentUser?.profileImageUri || currentUser?.avatar || '';
  const headerMenuAnimation = useRef(new Animated.Value(0)).current;
  const lowerHeaderAnimation = useRef(new Animated.Value(1)).current;
  const isHeaderMenuAnimating = useRef(false);
  const isLowerHeaderVisible = useRef(true);
  const lastScrollY = useRef(0);
  const [isHeaderMenuVisible, setIsHeaderMenuVisible] = useState(false);
  const headerMenuItems = [
    { key: 'dashboard', label: 'Dashboard', icon: require('../../assets/Dashboard_Icon.png'), route: 'petowner-screen' },
    { key: 'appointment', label: 'Appointment', icon: require('../../assets/Appointment_Icon.png'), route: 'PetOwnerAppointment' },
    { key: 'queue', label: 'My Queue', icon: require('../../assets/List.png'), route: 'PetOwnerQueue' },
    { key: 'mypets', label: 'My Pets', icon: require('../../assets/Pets_Icon.png'), route: 'PetOwnerMyPets' },
    { key: 'messages', label: 'Messages', icon: require('../../assets/Message_Icon.png'), route: 'PetOwnerMessages' },
    { key: 'medical', label: 'Medical Records', icon: require('../../assets/Medical_Icon.png'), route: 'PetOwnerMedRec' },
    { key: 'profile', label: 'Profile', icon: require('../../assets/Profile.png'), route: 'PetOwnerProfile' },
  ];

  useEffect(() => {
    const syncedProfile = buildProfileFromUser(loggedInUser);
    setProfileData(syncedProfile);
    // A photo saved mid-edit must not wipe the unsaved form fields.
    setDraftProfile((current) =>
      isEditingRef.current
        ? { ...current, profileImageUri: syncedProfile.profileImageUri }
        : syncedProfile
    );
  }, [loggedInUser]);

  // Show the saved photo even if it was changed on the web since login.
  const loggedInUserId = loggedInUser?.id;
  useEffect(() => {
    let active = true;
    getProfilePhotoUrl(loggedInUserId)
      .then((url) => {
        if (!active || !url) return;
        setProfileData((current) => ({ ...current, profileImageUri: url }));
        setDraftProfile((current) => ({ ...current, profileImageUri: url }));
      })
      .catch((error) => console.warn(error.message));
    return () => {
      active = false;
    };
  }, [loggedInUserId]);

  useEffect(() => {
    if (!showProfileToast) {
      return undefined;
    }

    const timer = setTimeout(() => {
      setShowProfileToast(false);
    }, 5000);

    return () => clearTimeout(timer);
  }, [showProfileToast]);

  const openEditMode = () => {
    setDraftProfile({
      ...profileData,
      firstName: '',
    });
    setFieldErrors({});
    setIsEditing(true);
  };

  const cancelEditMode = () => {
    setDraftProfile(profileData);
    setFieldErrors({});
    setIsEditing(false);
    setShowPhotoOptions(false);
  };

  const saveProfile = () => {
    const fullName = `${draftProfile.firstName || ''} ${draftProfile.lastName || ''}`.trim();
    const nextProfile = {
      ...draftProfile,
      fullName,
    };

    setProfileData(nextProfile);
    setShowSaveConfirm(false);
    setIsEditing(false);
    setToastContent(PROFILE_UPDATED_TOAST);
    setShowProfileToast(true);
    navigation.setParams({
      user: { ...(loggedInUser || {}), ...nextProfile },
    });
  };

  const validateProfileField = (field, value) => {
    switch (field) {
      case 'firstName':
        return value?.trim() ? '' : 'First name is required.';
      case 'lastName':
        return value?.trim() ? '' : 'Last name is required.';
      case 'contact':
        return isValidPhMobile(value) ? '' : INVALID_PH_MOBILE_MESSAGE;
      case 'emergencyContact':
        if (!value?.trim()) return 'Emergency contact is required.';
        return isValidPhMobile(value) ? '' : INVALID_PH_MOBILE_MESSAGE;
      case 'address':
        return value?.trim() ? '' : 'Address is required.';
      default:
        return '';
    }
  };

  const updateDraftField = (field, value) => {
    setDraftProfile((current) => ({ ...current, [field]: value }));

    if (fieldErrors[field]) {
      setFieldErrors((current) => ({ ...current, [field]: validateProfileField(field, value) }));
    }
  };

  const handleDonePress = () => {
    const fieldsToCheck = ['firstName', 'lastName', 'contact', 'emergencyContact', 'address'];
    const errors = {};

    fieldsToCheck.forEach((field) => {
      const message = validateProfileField(field, draftProfile[field]);
      if (message) errors[field] = message;
    });

    setFieldErrors(errors);

    if (Object.keys(errors).length > 0) {
      setShowRequiredFieldsModal(true);
      scrollAndFocusFirstInvalidField({ scrollViewRef, fieldPositions, fieldRefs, errors });
      return;
    }

    setShowSaveConfirm(true);
  };

  // Saved right away, like the web profile page: no need to tap Done.
  const savePhoto = async (asset) => {
    setPhotoUploading(true);
    try {
      const url = await uploadProfilePhoto(loggedInUser?.id, asset);
      setProfileData((current) => ({ ...current, profileImageUri: url }));
      setDraftProfile((current) => ({ ...current, profileImageUri: url }));
      navigation.setParams({
        user: { ...(loggedInUser || {}), ...profileData, avatar_url: url, profileImageUri: url },
      });
      setToastContent(PHOTO_UPDATED_TOAST);
      setShowProfileToast(true);
    } catch (error) {
      setPhotoError(error.message || 'Unable to update your profile photo. Please try again.');
    } finally {
      setPhotoUploading(false);
    }
  };

  const pickPhotoFromAlbum = async () => {
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();

      if (!permission.granted) {
        setPhotoError('Allow photo library access in your phone settings to choose a profile photo.');
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        quality: 0.85,
      });

      if (result.canceled || !result.assets?.length) {
        return;
      }

      savePhoto(result.assets[0]);
    } catch (error) {
      console.warn('Failed to open album picker for profile photo:', error);
    }
  };

  const pickPhotoFromFiles = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['image/*'],
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (result.canceled || !result.assets?.length) {
        return;
      }

      savePhoto(result.assets[0]);
    } catch (error) {
      console.warn('Failed to open file picker for profile photo:', error);
    }
  };

  const takePhotoWithCamera = async () => {
    try {
      const permission = await ImagePicker.requestCameraPermissionsAsync();

      if (!permission.granted) {
        setPhotoError('Allow camera access in your phone settings to take a profile photo.');
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        allowsEditing: true,
        quality: 0.85,
      });

      if (result.canceled || !result.assets?.length) {
        return;
      }

      savePhoto(result.assets[0]);
    } catch (error) {
      console.warn('Failed to open camera for profile photo:', error);
    }
  };

  const handlePhotoOptionPress = (action) => {
    setShowPhotoOptions(false);
    setTimeout(() => {
      action();
    }, Platform.OS === 'ios' ? 280 : 120);
  };

  const openPhotoOptions = () => {
    if (photoUploading) {
      return;
    }

    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: ['Cancel', 'Choose from Album', 'Choose from Files', 'Use Camera'],
          cancelButtonIndex: 0,
          userInterfaceStyle: 'light',
        },
        (buttonIndex) => {
          if (buttonIndex === 1) {
            pickPhotoFromAlbum();
          } else if (buttonIndex === 2) {
            pickPhotoFromFiles();
          } else if (buttonIndex === 3) {
            takePhotoWithCamera();
          }
        }
      );
      return;
    }

    setShowPhotoOptions(true);
  };

  const openHeaderMenu = () => {
    if (isHeaderMenuVisible || isHeaderMenuAnimating.current) {
      return;
    }

    isHeaderMenuAnimating.current = true;
    setIsHeaderMenuVisible(true);
    headerMenuAnimation.stopAnimation();
    Animated.timing(headerMenuAnimation, {
      toValue: 1,
      duration: 240,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      isHeaderMenuAnimating.current = false;
    });
  };

  const closeHeaderMenu = (onClosed) => {
    if (isHeaderMenuAnimating.current) {
      return;
    }

    if (!isHeaderMenuVisible) {
      onClosed?.();
      return;
    }

    isHeaderMenuAnimating.current = true;
    headerMenuAnimation.stopAnimation();
    Animated.timing(headerMenuAnimation, {
      toValue: 0,
      duration: 220,
      easing: Easing.inOut(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      isHeaderMenuAnimating.current = false;
      setIsHeaderMenuVisible(false);
      onClosed?.();
    });
  };

  const toggleHeaderMenu = () => {
    if (isHeaderMenuVisible) {
      closeHeaderMenu();
      return;
    }

    scrollViewRef.current?.scrollTo({ y: 0, animated: true });
    openHeaderMenu();
  };

  const handleHeaderMenuPress = (routeName) => {
    closeHeaderMenu();
    navigation.navigate(routeName, { user: currentUser });
  };

  const animateLowerHeader = (toValue) => {
    const shouldBeVisible = toValue === 1;

    if (isLowerHeaderVisible.current === shouldBeVisible) {
      return;
    }

    isLowerHeaderVisible.current = shouldBeVisible;
    lowerHeaderAnimation.stopAnimation();
    Animated.timing(lowerHeaderAnimation, {
      toValue,
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    }).start();
  };

  const handleScroll = (event) => {
    const currentScrollY = event.nativeEvent.contentOffset.y;

    if (currentScrollY > lastScrollY.current + 4 && currentScrollY > 8) {
      if (isHeaderMenuVisible) {
        closeHeaderMenu(() => animateLowerHeader(0));
        lastScrollY.current = currentScrollY;
        return;
      }
      animateLowerHeader(0);
    } else if (currentScrollY < lastScrollY.current - 4 || currentScrollY <= 0) {
      animateLowerHeader(1);
    }

    lastScrollY.current = currentScrollY;
  };

  return (
    <LinearGradient
      colors={['#f7fbfc', '#eef7f8', '#ffffff']}
      style={styles.background}
    >
      <SafeAreaView style={styles.container}>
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
              onPress={() => navigation.navigate('petowner-screen', { user: currentUser })}
              activeOpacity={0.85}
            >
              <View style={styles.logoWrap}>
                <Image
                  source={require('../../assets/paw1.png')}
                  style={styles.headerLogo}
                  resizeMode="contain"
                />
              </View>

              <View style={styles.brandBlock}>
                <Text style={styles.headerTitle}>PawCruz</Text>
                <Text style={styles.headerSubtitle}>Pet Owner Profile</Text>
              </View>
            </TouchableOpacity>

            <View style={styles.headerActions}>
              <TouchableOpacity
                style={styles.notifButton}
                onPress={() => navigation.navigate('PetOwnerNotif', { user: currentUser })}
                activeOpacity={0.85}
              >
                <View style={styles.notifBadge} />
                <Image
                  source={require('../../assets/Bell_Icon.png')}
                  style={styles.notifIcon}
                  resizeMode="contain"
                />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.profileButton}
                onPress={() => navigation.navigate('PetOwnerProfile', { user: currentUser })}
                activeOpacity={0.85}
              >
                {profileImageUri ? (
                  <Image
                    source={{ uri: profileImageUri }}
                    style={styles.profileButtonImage}
                    resizeMode="cover"
                  />
                ) : (
                  <Image
                    source={DEFAULT_PROFILE_IMAGE}
                    style={styles.profileIcon}
                    resizeMode="contain"
                  />
                )}
              </TouchableOpacity>
            </View>
            </View>
          </LinearGradient>

          {showProfileToast ? (
            <View style={styles.notificationToast}>
              <View style={styles.notificationPointer} />
              <Text style={styles.notificationToastTitle}>{toastContent.title}</Text>
              <Text style={styles.notificationToastText}>{toastContent.text}</Text>
            </View>
          ) : null}

          <Animated.View
            style={[
              styles.headerBottomRowWrap,
              {
                maxHeight: lowerHeaderAnimation.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, 96],
                }),
                opacity: lowerHeaderAnimation,
                transform: [
                  {
                    translateY: lowerHeaderAnimation.interpolate({
                      inputRange: [0, 1],
                      outputRange: [-18, 0],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={styles.headerBottomRow}>
            <TouchableOpacity
              style={styles.menuTriggerButton}
              onPress={toggleHeaderMenu}
              activeOpacity={0.85}
            >
              <Image
                source={require('../../assets/List.png')}
                style={styles.menuTriggerIcon}
                resizeMode="contain"
              />
            </TouchableOpacity>

            <View style={styles.ownerSummary}>
              <Text style={styles.headerCaption}>Account overview</Text>
              <Text style={styles.ownerName}>{profileData.username}</Text>
            </View>
            </View>
          </Animated.View>

          {isHeaderMenuVisible ? (
            <Animated.View
              style={[
                styles.headerMenuPanel,
                {
                  opacity: headerMenuAnimation,
                  transform: [
                    {
                      translateY: headerMenuAnimation.interpolate({
                        inputRange: [0, 1],
                        outputRange: [-18, 0],
                      }),
                    },
                    {
                      scale: headerMenuAnimation.interpolate({
                        inputRange: [0, 1],
                        outputRange: [0.96, 1],
                      }),
                    },
                  ],
                },
              ]}
            >
              {headerMenuItems.map((item, index) => {
                const itemEnterStart = index * 0.08;
                const itemEnterMid = Math.min(itemEnterStart + 0.45, 0.99);
                const itemOpacity = headerMenuAnimation.interpolate({
                  inputRange: [itemEnterStart, itemEnterMid, 1],
                  outputRange: [0, 1, 1],
                  extrapolate: 'clamp',
                });
                const itemTranslateY = headerMenuAnimation.interpolate({
                  inputRange: [itemEnterStart, 1],
                  outputRange: [14, 0],
                  extrapolate: 'clamp',
                });
                const itemScale = headerMenuAnimation.interpolate({
                  inputRange: [itemEnterStart, 1],
                  outputRange: [0.97, 1],
                  extrapolate: 'clamp',
                });

                return (
                  <Animated.View
                    key={item.key}
                    style={{
                      opacity: itemOpacity,
                      transform: [{ translateY: itemTranslateY }, { scale: itemScale }],
                    }}
                  >
                    <TouchableOpacity
                      style={styles.headerMenuItem}
                      onPress={() => handleHeaderMenuPress(item.route)}
                      activeOpacity={0.88}
                    >
                      <View style={styles.headerMenuItemIconWrap}>
                        <Image
                          source={item.icon}
                          style={styles.headerMenuItemIcon}
                          resizeMode="contain"
                        />
                      </View>
                      <Text style={styles.headerMenuItemLabel}>{item.label}</Text>
                    </TouchableOpacity>
                  </Animated.View>
                );
              })}
            </Animated.View>
          ) : null}
        </LinearGradient>

        <ScrollView
          ref={scrollViewRef}
          onScroll={handleScroll}
          scrollEventThrottle={16}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}
        >
          <View style={styles.sectionHeaderWrap}>
            <Text style={styles.sectionTitle}>
              {isEditing ? 'Edit Profile' : 'Profile Overview'}
            </Text>
            <Text style={styles.sectionSubtitle}>
              {isEditing
                ? 'Update your profile details just like the pet edit flow'
                : 'Main owner information and quick account summary'}
            </Text>
          </View>

          <View style={styles.profileCard}>
            <View style={styles.profileTopRow}>
              <View style={styles.avatarSection}>
                <TouchableOpacity
                  style={styles.avatarWrap}
                  onPress={openPhotoOptions}
                  activeOpacity={0.9}
                  disabled={photoUploading}
                  accessibilityRole="button"
                  accessibilityLabel="Change profile photo"
                >
                  {((isEditing ? draftProfile.profileImageUri : profileData.profileImageUri)) ? (
                    <Image
                      source={{
                        uri: isEditing
                          ? draftProfile.profileImageUri
                          : profileData.profileImageUri,
                      }}
                      style={styles.avatarCustom}
                      resizeMode="cover"
                    />
                    ) : (
                      <Image
                        source={DEFAULT_PROFILE_IMAGE}
                        style={styles.avatar}
                        resizeMode="contain"
                      />
                    )}

                  {photoUploading ? (
                    <View style={photoStyles.uploadingOverlay}>
                      <ActivityIndicator color="#ffffff" />
                    </View>
                  ) : null}
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.avatarPlusButton}
                  onPress={openPhotoOptions}
                  activeOpacity={0.9}
                  disabled={photoUploading}
                  accessibilityRole="button"
                  accessibilityLabel="Change profile photo"
                >
                  <Text style={styles.avatarPlusText}>+</Text>
                </TouchableOpacity>
              </View>

              <View style={styles.profileTopContent}>
                <Text style={styles.profileName}>
                  {isEditing ? draftProfile.username : profileData.username}
                </Text>
                <Text style={photoStyles.photoHint}>
                  {photoUploading ? 'Uploading photo…' : 'Tap your photo to change it'}
                </Text>
              </View>
            </View>

            {isEditing ? (
              <View style={styles.formCard}>
                <View onLayout={(e) => { fieldPositions.current.firstName = e.nativeEvent.layout.y; }}>
                  <Text style={styles.formLabel}>
                    First Name<Text style={styles.requiredMark}> *</Text>
                  </Text>
                  <TextInput
                    ref={(el) => { fieldRefs.current.firstName = el; }}
                    value={draftProfile.firstName}
                    onChangeText={(value) => updateDraftField('firstName', value)}
                    style={[styles.inputField, fieldErrors.firstName && styles.inputInvalid]}
                    placeholder="Enter first name"
                    placeholderTextColor="#87a0b1"
                  />
                  {!!fieldErrors.firstName && <Text style={styles.fieldErrorText}>{fieldErrors.firstName}</Text>}
                </View>

                <View onLayout={(e) => { fieldPositions.current.lastName = e.nativeEvent.layout.y; }}>
                  <Text style={styles.formLabel}>
                    Last Name<Text style={styles.requiredMark}> *</Text>
                  </Text>
                  <TextInput
                    ref={(el) => { fieldRefs.current.lastName = el; }}
                    value={draftProfile.lastName}
                    onChangeText={(value) => updateDraftField('lastName', value)}
                    style={[styles.inputField, fieldErrors.lastName && styles.inputInvalid]}
                    placeholder="Enter last name"
                    placeholderTextColor="#87a0b1"
                  />
                  {!!fieldErrors.lastName && <Text style={styles.fieldErrorText}>{fieldErrors.lastName}</Text>}
                </View>

                <Text style={styles.formLabel}>
                  Username<Text style={styles.requiredMark}> *</Text>
                </Text>
                <TextInput
                  value={draftProfile.username}
                  editable={false}
                  style={[styles.inputField, styles.disabledInputField]}
                  placeholderTextColor="#9aaebd"
                />

                <Text style={styles.formLabel}>
                  Email<Text style={styles.requiredMark}> *</Text>
                </Text>
                <TextInput
                  value={draftProfile.email}
                  editable={false}
                  style={[styles.inputField, styles.disabledInputField]}
                  placeholderTextColor="#9aaebd"
                />

                <View onLayout={(e) => { fieldPositions.current.contact = e.nativeEvent.layout.y; }}>
                  <Text style={styles.formLabel}>
                    Contact<Text style={styles.requiredMark}> *</Text>
                  </Text>
                  <TextInput
                    ref={(el) => { fieldRefs.current.contact = el; }}
                    value={draftProfile.contact}
                    onChangeText={(value) =>
                      updateDraftField('contact', sanitizePhoneInput(value))
                    }
                    style={[styles.inputField, fieldErrors.contact && styles.inputInvalid]}
                    placeholder="09XXXXXXXXX"
                    placeholderTextColor="#87a0b1"
                    keyboardType="number-pad"
                    maxLength={11}
                  />
                  {!!fieldErrors.contact && <Text style={styles.fieldErrorText}>{fieldErrors.contact}</Text>}
                </View>

                <View onLayout={(e) => { fieldPositions.current.emergencyContact = e.nativeEvent.layout.y; }}>
                  <Text style={styles.formLabel}>
                    Emergency Contact<Text style={styles.requiredMark}> *</Text>
                  </Text>
                  <TextInput
                    ref={(el) => { fieldRefs.current.emergencyContact = el; }}
                    value={draftProfile.emergencyContact}
                    onChangeText={(value) =>
                      updateDraftField(
                        'emergencyContact',
                        sanitizePhoneInput(value)
                      )
                    }
                    style={[styles.inputField, fieldErrors.emergencyContact && styles.inputInvalid]}
                    placeholder="Enter emergency contact"
                    placeholderTextColor="#87a0b1"
                    keyboardType="number-pad"
                    maxLength={11}
                  />
                  {!!fieldErrors.emergencyContact && <Text style={styles.fieldErrorText}>{fieldErrors.emergencyContact}</Text>}
                </View>

                <View onLayout={(e) => { fieldPositions.current.address = e.nativeEvent.layout.y; }}>
                  <Text style={styles.formLabel}>
                    Address<Text style={styles.requiredMark}> *</Text>
                  </Text>
                  <TextInput
                    ref={(el) => { fieldRefs.current.address = el; }}
                    value={draftProfile.address}
                    onChangeText={(value) => updateDraftField('address', value)}
                    style={[styles.inputField, fieldErrors.address && styles.inputInvalid]}
                    placeholder="Enter address"
                    placeholderTextColor="#87a0b1"
                  />
                  {!!fieldErrors.address && <Text style={styles.fieldErrorText}>{fieldErrors.address}</Text>}
                </View>
              </View>
            ) : (
              <View style={styles.infoGrid}>
                <View style={styles.infoItem}>
                  <Text style={styles.infoLabel}>Full Name</Text>
                  <Text style={styles.infoValue}>{profileData.fullName}</Text>
                </View>
                <View style={styles.infoItem}>
                  <Text style={styles.infoLabel}>Email</Text>
                  <Text style={styles.infoValue}>{profileData.email || 'No email found'}</Text>
                </View>
                <View style={styles.infoItem}>
                  <Text style={styles.infoLabel}>Contact</Text>
                  <Text style={styles.infoValue}>{profileData.contact}</Text>
                </View>
                <View style={styles.infoItem}>
                  <Text style={styles.infoLabel}>Emergency</Text>
                  <Text style={styles.infoValue}>{profileData.emergencyContact}</Text>
                </View>
              </View>
            )}
          </View>

          <View style={styles.sectionHeaderWrap}>
            <Text style={styles.sectionTitle}>Account Actions</Text>
            <Text style={styles.sectionSubtitle}>
              Update your account or safely sign out
            </Text>
          </View>

          <View style={styles.actionCard}>
            {isEditing ? (
              <>
                <TouchableOpacity
                  style={styles.editButton}
                  onPress={handleDonePress}
                  activeOpacity={0.9}
                >
                  <Text style={styles.editButtonText}>Done</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.cancelEditButton}
                  onPress={cancelEditMode}
                  activeOpacity={0.9}
                >
                  <Text style={styles.cancelEditButtonText}>Cancel</Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                <TouchableOpacity
                  style={styles.editButton}
                  onPress={openEditMode}
                  activeOpacity={0.9}
                >
                  <Text style={styles.editButtonText}>Edit Profile</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.logoutButton}
                  onPress={() => setShowLogoutModal(true)}
                  activeOpacity={0.9}
                >
                  <Text style={styles.logoutButtonText}>Logout</Text>
                </TouchableOpacity>
              </>
            )}
          </View>
        </ScrollView>

        <View style={styles.bottomNav}>
          <TouchableOpacity
            style={[styles.navItem, styles.activeNavItem]}
            onPress={() => navigation.navigate('PetOwnerQuickAssist', { user: currentUser })}
            activeOpacity={0.9}
          >
            <View style={[styles.navIconWrap, styles.activeNavIconWrap]}>
              <Image
                source={require('../../assets/support.png')}
                style={[styles.navIcon, styles.activeNavIcon]}
                resizeMode="contain"
              />
            </View>
          </TouchableOpacity>
        </View>

        <Modal
          transparent
          animationType="fade"
          visible={showRequiredFieldsModal}
          onRequestClose={() => setShowRequiredFieldsModal(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>Required Fields</Text>
              <Text style={styles.modalMessage}>
                Please complete all required fields before saving your profile.
              </Text>
              <TouchableOpacity
                style={styles.modalPrimaryButtonFull}
                onPress={() => setShowRequiredFieldsModal(false)}
                activeOpacity={0.9}
              >
                <Text style={styles.modalPrimaryText}>OK</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        <Modal
          transparent
          animationType="fade"
          visible={!!photoError}
          onRequestClose={() => setPhotoError('')}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>Photo Not Updated</Text>
              <Text style={styles.modalMessage}>{photoError}</Text>
              <TouchableOpacity
                style={styles.modalPrimaryButtonFull}
                onPress={() => setPhotoError('')}
                activeOpacity={0.9}
              >
                <Text style={styles.modalPrimaryText}>OK</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        <Modal
          transparent
          animationType="fade"
          visible={showPhotoOptions}
          onRequestClose={() => setShowPhotoOptions(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.photoModalCard}>
              <Text style={styles.modalTitle}>Update Profile Photo</Text>
              <Text style={styles.modalMessage}>
                Choose how you want to add your profile picture.
              </Text>

              <TouchableOpacity
                style={styles.photoOptionButton}
                onPress={() => handlePhotoOptionPress(pickPhotoFromAlbum)}
                activeOpacity={0.9}
              >
                <Text style={styles.photoOptionText}>Choose from Album</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.photoOptionButton}
                onPress={() => handlePhotoOptionPress(pickPhotoFromFiles)}
                activeOpacity={0.9}
              >
                <Text style={styles.photoOptionText}>Choose from Files</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.photoOptionButton}
                onPress={() => handlePhotoOptionPress(takePhotoWithCamera)}
                activeOpacity={0.9}
              >
                <Text style={styles.photoOptionText}>Use Camera</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.photoOptionCancelButton}
                onPress={() => setShowPhotoOptions(false)}
                activeOpacity={0.9}
              >
                <Text style={styles.photoOptionCancelText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </Modal>

        <Modal
          transparent
          animationType="fade"
          visible={showSaveConfirm}
          onRequestClose={() => setShowSaveConfirm(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>Save Profile</Text>
              <Text style={styles.modalMessage}>
                Are you sure you want to save these profile changes?
              </Text>
              <View style={styles.modalButtonRow}>
                <TouchableOpacity
                  style={styles.modalSecondaryButton}
                  onPress={() => setShowSaveConfirm(false)}
                  activeOpacity={0.9}
                >
                  <Text style={styles.modalSecondaryText}>No</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.modalPrimaryButton}
                  onPress={saveProfile}
                  activeOpacity={0.9}
                >
                  <Text style={styles.modalPrimaryText}>Yes</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        <CustomModal
          show={showLogoutModal}
          onClose={() => setShowLogoutModal(false)}
          extraAction={
            <>
              <TouchableOpacity
                style={styles.confirmBtn}
                onPress={() => {
                  setShowLogoutModal(false);
                  navigation.replace('login');
                }}
                activeOpacity={0.9}
              >
                <Text style={styles.confirmBtnText}>Logout</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setShowLogoutModal(false)}
                activeOpacity={0.9}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
            </>
          }
        >
          Are you sure you want to logout?
        </CustomModal>
      </SafeAreaView>
    </LinearGradient>
  );
};

const photoStyles = StyleSheet.create({
  uploadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(20, 73, 94, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  photoHint: {
    marginTop: 4,
    fontSize: 12,
    color: '#5f7d90',
  },
});

export default PetOwnerProfile;
